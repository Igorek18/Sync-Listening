import time

from backend.redis_client import redis_client
from backend.socket_events import sio, check_room_owner, get_member
from backend.services.queue_service import (
    get_queue,
    add_to_queue,
    remove_from_queue,
    move_in_queue,
    pop_next_from_queue,
)


async def send_queue_update(code: str):
    queue = await get_queue(code)

    # Оба события поддерживаются клиентом для совместимости.
    await sio.emit("queue_update", queue, room=code)
    await sio.emit("queue_updated", queue, room=code)


@sio.event
async def queue_get(sid, data=None):
    """Отправляет участнику актуальную очередь после входа в комнату."""
    code, _ = await get_member(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {"message": "Сначала войдите в комнату"},
            to=sid,
        )
        return

    await sio.emit(
        "queue_update",
        await get_queue(code),
        to=sid,
    )


@sio.event
async def queue_add(sid, data):
    code, _ = await get_member(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {"message": "Сначала войдите в комнату"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        return

    success = await add_to_queue(code, track_id)

    if not success:
        await sio.emit(
            "queue_error",
            {
                "message": (
                    "Композиция не найдена, уже добавлена "
                    "или ещё не одобрена"
                )
            },
            to=sid,
        )
        return

    await send_queue_update(code)


@sio.event
async def queue_remove(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {"message": "Только создатель может изменять очередь"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        return

    await remove_from_queue(code, track_id)
    await send_queue_update(code)


@sio.event
async def queue_move(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {"message": "Только создатель может изменять очередь"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    try:
        position = int(data.get("position", 0))
    except (ValueError, TypeError):
        return

    if not track_id:
        return

    success = await move_in_queue(code, track_id, position)

    if not success:
        await sio.emit(
            "queue_error",
            {"message": "Не удалось переместить композицию"},
            to=sid,
        )
        return

    await send_queue_update(code)


@sio.event
async def queue_play_next(sid, data=None):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "queue_error",
            {"message": "Только создатель может запускать очередь"},
            to=sid,
        )
        return

    track = await pop_next_from_queue(code)

    if not track:
        await sio.emit(
            "queue_error",
            {"message": "Очередь пуста"},
            to=sid,
        )
        await send_queue_update(code)
        return

    track_type = track.get("track_type", "mp3")
    youtube_id = track.get("youtube_id", "")
    updated_at = time.time()

    await redis_client.hset(
        f"room:{code}",
        mapping={
            "track_id": track["id"],
            "track_url": track.get("url", ""),
            "track_title": track.get("title", "Без названия"),
            "track_type": track_type,
            "youtube_id": youtube_id,
            "playing": "true",
            "position": "0",
            "updated_at": str(updated_at),
        },
    )

    await sio.emit(
        "playback_changed",
        {
            "action": "play",
            "track_id": track["id"],
            "track_url": track.get("url", ""),
            "track_title": track.get("title", "Без названия"),
            "track_type": track_type,
            "youtube_id": youtube_id,
            "playing": True,
            "position": 0,
            "updated_at": updated_at,
        },
        room=code,
    )

    await send_queue_update(code)