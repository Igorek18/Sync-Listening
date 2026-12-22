from backend.redis_client import redis_client
from backend.services.track_service import get_track


def voting_state_key(code: str):
    return f"room:{code}:vote:state"


def voting_candidates_key(code: str):
    return f"room:{code}:vote:candidates"


def voting_votes_key(code: str):
    return f"room:{code}:vote:votes"


async def add_candidate(code: str, track_id: str):
    track = await get_track(track_id)

    if not track or track.get("pending") == "true":
        return False

    await redis_client.sadd(
        voting_candidates_key(code),
        track_id,
    )

    return True


async def remove_candidate(code: str, track_id: str):
    await redis_client.srem(
        voting_candidates_key(code),
        track_id,
    )

    votes = await redis_client.hgetall(
        voting_votes_key(code)
    )

    for voter_id, voted_track_id in votes.items():
        if voted_track_id == track_id:
            await redis_client.hdel(
                voting_votes_key(code),
                voter_id,
            )


async def start_voting(code: str):
    candidates_count = await redis_client.scard(
        voting_candidates_key(code)
    )

    if candidates_count == 0:
        return False

    await redis_client.delete(
        voting_votes_key(code)
    )

    await redis_client.set(
        voting_state_key(code),
        "true",
    )

    return True


async def close_voting(code: str):
    await redis_client.set(
        voting_state_key(code),
        "false",
    )

    return await get_voting_state(code)


async def cast_vote(
    code: str,
    voter_id: str,
    track_id: str,
):
    """Регистрирует или изменяет голос участника."""

    active = await redis_client.get(
        voting_state_key(code)
    )

    if active != "true":
        return {
            "success": False,
            "message": "Голосование сейчас не активно",
        }

    is_candidate = await redis_client.sismember(
        voting_candidates_key(code),
        track_id,
    )

    if not is_candidate:
        return {
            "success": False,
            "message": "Этой композиции нет среди кандидатов",
        }

    # Один SID соответствует одному участнику.
    # Повторный голос заменяет предыдущий.
    await redis_client.hset(
        voting_votes_key(code),
        voter_id,
        track_id,
    )

    return {
        "success": True,
        "message": "Голос учтён",
    }


async def get_voting_state(code: str):
    active = await redis_client.get(
        voting_state_key(code)
    )

    candidate_ids = await redis_client.smembers(
        voting_candidates_key(code)
    )

    votes = await redis_client.hgetall(
        voting_votes_key(code)
    )

    candidates = []

    for track_id in candidate_ids:
        track = await get_track(track_id)

        if not track or track.get("pending") == "true":
            continue

        count = sum(
            1
            for voted_track_id in votes.values()
            if voted_track_id == track_id
        )

        candidates.append({
            "track_id": track_id,
            "title": track.get("title", "Без названия"),
            "url": track.get("url", ""),
            "track_type": track.get("track_type", "mp3"),
            "youtube_id": track.get("youtube_id", ""),
            "votes": count,
        })

    candidates.sort(
        key=lambda item: (
            -item["votes"],
            item["title"].casefold(),
        )
    )

    return {
        "active": active == "true",
        "total_votes": len(votes),
        "candidates": candidates,
    }