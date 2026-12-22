from backend.redis_client import redis_client
from backend.services.track_service import get_track


def queue_key(code: str):
    return f"room:{code}:queue"


async def get_queue(code: str):
    key = queue_key(code)

    track_ids = await redis_client.lrange(
        key,
        0,
        -1,
    )

    queue = []

    for track_id in track_ids:
        track = await get_track(track_id)

        if not track or track.get("pending") == "true":
            await redis_client.lrem(
                key,
                0,
                track_id,
            )
            continue

        queue.append(track)

    return queue


async def add_to_queue(code: str, track_id: str):
    track = await get_track(track_id)

    if not track or track.get("pending") == "true":
        return False

    key = queue_key(code)

    existing_ids = await redis_client.lrange(
        key,
        0,
        -1,
    )

    if track_id in existing_ids:
        return False

    await redis_client.rpush(
        key,
        track_id,
    )

    return True


async def remove_from_queue(code: str, track_id: str):
    removed = await redis_client.lrem(
        queue_key(code),
        0,
        track_id,
    )

    return removed > 0


async def move_in_queue(
    code: str,
    track_id: str,
    new_position: int,
):
    key = queue_key(code)

    track_ids = await redis_client.lrange(
        key,
        0,
        -1,
    )

    if track_id not in track_ids:
        return False

    old_position = track_ids.index(track_id)

    new_position = max(
        0,
        min(new_position, len(track_ids) - 1),
    )

    if old_position == new_position:
        return True

    track_ids.pop(old_position)
    track_ids.insert(new_position, track_id)

    async with redis_client.pipeline(transaction=True) as pipe:
        pipe.delete(key)

        if track_ids:
            pipe.rpush(key, *track_ids)

        await pipe.execute()

    return True


async def pop_next_from_queue(code: str):
    key = queue_key(code)

    while True:
        track_id = await redis_client.lpop(key)

        if not track_id:
            return None

        track = await get_track(track_id)

        if not track or track.get("pending") == "true":
            continue

        return track


async def clear_queue(code: str):
    await redis_client.delete(
        queue_key(code)
    )