
from backend.redis_client import redis_client


def get_vote_keys(code: str):
    """Формирует ключи голосования для комнаты."""

    prefix = f"room:{code}:vote"

    return {
        "state": f"{prefix}:state",
        "candidates": f"{prefix}:candidates",
        "votes": f"{prefix}:votes"
    }


async def add_candidate(code: str, track_id: str):
    """Добавляет композицию в список кандидатов."""

    track = await redis_client.hgetall(f"track:{track_id}")

    if not track:
        return False

    keys = get_vote_keys(code)

    await redis_client.sadd(
        keys["candidates"],
        track_id
    )

    return True


async def remove_candidate(code: str, track_id: str):
    """Удаляет композицию из голосования."""

    keys = get_vote_keys(code)

    await redis_client.srem(
        keys["candidates"],
        track_id
    )

    # Удаляем голоса за эту композицию
    votes = await redis_client.hgetall(keys["votes"])

    for voter, voted_track in votes.items():
        if voted_track == track_id:
            await redis_client.hdel(
                keys["votes"],
                voter
            )

    return True


async def start_voting(code: str):
    """Запускает новое голосование."""

    room_key = f"room:{code}"

    if not await redis_client.exists(room_key):
        return False

    keys = get_vote_keys(code)

    candidates = await redis_client.scard(
        keys["candidates"]
    )

    if candidates == 0:
        return False

    # Предыдущее голосование завершается,
    # голоса участников обнуляются.
    await redis_client.delete(keys["votes"])

    await redis_client.hset(
        keys["state"],
        mapping={
            "active": "true"
        }
    )

    return True


async def close_voting(code: str):
    """Завершает голосование."""

    keys = get_vote_keys(code)

    await redis_client.hset(
        keys["state"],
        "active",
        "false"
    )

    return True


async def cast_vote(code: str, voter_id: str, track_id: str):
    """Сохраняет или изменяет голос участника."""

    keys = get_vote_keys(code)

    state = await redis_client.hgetall(
        keys["state"]
    )

    if state.get("active") != "true":
        return {
            "success": False,
            "message": "Голосование не активно"
        }

    # Проверяем участие пользователя в комнате
    member_exists = await redis_client.hexists(
        f"room:{code}:members",
        voter_id
    )

    if not member_exists:
        return {
            "success": False,
            "message": "Ты не состоишь в этой комнате"
        }

    # Проверяем наличие композиции среди кандидатов
    candidate_exists = await redis_client.sismember(
        keys["candidates"],
        track_id
    )

    if not candidate_exists:
        return {
            "success": False,
            "message": "Этой композиции нет в голосовании"
        }

    # HSET заменяет предыдущий голос участника,
    # поэтому повторное голосование не увеличивает число голосов.
    await redis_client.hset(
        keys["votes"],
        voter_id,
        track_id
    )

    return {
        "success": True,
        "message": "Голос сохранён"
    }


async def get_voting_state(code: str):
    """Возвращает состояние голосования и количество голосов."""

    keys = get_vote_keys(code)

    state = await redis_client.hgetall(
        keys["state"]
    )

    candidate_ids = await redis_client.smembers(
        keys["candidates"]
    )

    votes = await redis_client.hgetall(
        keys["votes"]
    )

    results = []

    for track_id in candidate_ids:

        track = await redis_client.hgetall(
            f"track:{track_id}"
        )

        if not track:
            continue

        vote_count = sum(
            1 for voted_track in votes.values()
            if voted_track == track_id
        )

        results.append({
            "track_id": track_id,
            "title": track.get("title", "Неизвестный трек"),
            "url": track.get("url", ""),
            "votes": vote_count
        })

    # Сначала композиции с большим числом голосов
    results.sort(
        key=lambda item: item["votes"],
        reverse=True
    )

    return {
        "active": state.get("active") == "true",
        "total_votes": len(votes),
        "candidates": results
    }
