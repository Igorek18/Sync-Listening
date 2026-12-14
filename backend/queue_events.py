
import time

from backend.socket_events import (
    sio,
    get_member,
    check_room_owner,
    send_system_message
)

from backend.redis_client import redis_client

from backend.services.queue_service import (
    get_queue,
    add_to_queue,
    remove_from_queue,
    move_in_queue,
    pop_next_from_queue
)


async def send_queue_update(code: str):
    await sio.emit(
        "queue_update",
        await get_queue(code),
        room=code
    )


@sio.event
async def queue_get(sid, data=None):
    code, username = await get_member(sid)

    if not code:
        return

    await sio.emit(
        "queue_update",
        await get_queue(code),
        to=sid
    )


@sio.event
async def queue_add(sid, data):
    code, username = await get_member(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {"message": "Сначала войдите в комнату"},
            to=sid
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        return

    track = await add_to_queue(code, track_id)

    if not track:
        await sio.emit(
            "queue_error",
            {
                "message":
                    "Композиция не найдена или уже находится в очереди"
            },
            to=sid
        )
        return

    await send_queue_update(code)

    await send_system_message(
        code,
        f"{username} добавил в очередь: {track['title']}"
    )


@sio.event
async def queue_remove(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {
                "message":
                    "Только создатель может удалять треки из очереди"
            },
            to=sid
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        return

    success = await remove_from_queue(code, track_id)

    if not success:
        await sio.emit(
            "queue_error",
            {"message": "Композиция не найдена в очереди"},
            to=sid
        )
        return

    await send_queue_update(code)


@sio.event
async def queue_move(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {
                "message":
                    "Только создатель может менять порядок очереди"
            },
            to=sid
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    try:
        position = int(data.get("position"))
    except (ValueError, TypeError):
        return

    success = await move_in_queue(
        code,
        track_id,
        position
    )

    if not success:
        await sio.emit(
            "queue_error",
            {"message": "Не удалось переместить композицию"},
            to=sid
        )
        return

    await send_queue_update(code)


@sio.event
async def queue_play_next(sid, data=None):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {
                "message":
                    "Только создатель может включать следующий трек"
            },
            to=sid
        )
        return

    track = await pop_next_from_queue(code)

    if not track:
        await sio.emit(
            "queue_error",
            {"message": "Очередь пуста"},
            to=sid
        )
        return

    room_key = f"room:{code}"
    updated_at = time.time()

    await redis_client.hset(
        room_key,
        mapping={
            "track_id": track["id"],
            "track_url": track["url"],
            "track_title": track["title"],
            "playing": "true",
            "position": "0",
            "updated_at": str(updated_at)
        }
    )

    await sio.emit(
        "playback_changed",
        {
            "action": "play",
            "source": "queue",
            "track_id": track["id"],
            "track_url": track["url"],
            "track_title": track["title"],
            "playing": True,
            "position": 0,
            "updated_at": updated_at
        },
        room=code
    )

    await send_queue_update(code)

    await send_system_message(
        code,
        f"Воспроизводится следующая композиция: {track['title']}"
    )
