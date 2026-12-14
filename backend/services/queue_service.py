
from backend.redis_client import redis_client
from backend.services.track_service import get_track


def get_queue_key(code: str):
    return f"room:{code}:queue"


async def get_queue(code: str):
    track_ids = await redis_client.lrange(
        get_queue_key(code), 0, -1
    )

    queue = []

    for track_id in track_ids:
        track = await get_track(track_id)

        if track:
            queue.append(track)

    return queue


async def add_to_queue(code: str, track_id: str):
    track = await get_track(track_id)

    if not track:
        return None

    key = get_queue_key(code)

    if await redis_client.lpos(key, track_id) is not None:
        return None

    await redis_client.rpush(key, track_id)

    return track


async def remove_from_queue(code: str, track_id: str):
    removed = await redis_client.lrem(
        get_queue_key(code),
        1,
        track_id
    )

    return removed > 0


async def move_in_queue(code: str, track_id: str, new_position: int):
    key = get_queue_key(code)

    track_ids = await redis_client.lrange(key, 0, -1)

    if track_id not in track_ids:
        return False

    if new_position < 0 or new_position >= len(track_ids):
        return False

    track_ids.remove(track_id)
    track_ids.insert(new_position, track_id)

    async with redis_client.pipeline(transaction=True) as pipe:
        pipe.delete(key)

        if track_ids:
            pipe.rpush(key, *track_ids)

        await pipe.execute()

    return True


async def pop_next_from_queue(code: str):
    track_id = await redis_client.lpop(
        get_queue_key(code)
    )

    if not track_id:
        return None

    return await get_track(track_id)


async def clear_queue(code: str):
    await redis_client.delete(
        get_queue_key(code)
    )
