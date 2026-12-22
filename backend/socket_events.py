
import uuid
import secrets
import time
import json

from pathlib import Path
from datetime import datetime

import socketio

from backend.redis_client import redis_client
from backend.config import (
    CHAT_HISTORY_LIMIT,
    MAX_MESSAGE_LENGTH,
    MAX_FILE_SIZE,
)

from backend.services.track_service import (
    save_track,
    save_pending_track,
    save_youtube_track,
    delete_pending_track,
    delete_track,
    get_track,
    get_all_tracks,
)

from backend.services.voting_service import (
    add_candidate,
    remove_candidate,
    start_voting,
    close_voting,
    cast_vote,
    get_voting_state,
)

from backend.services.proposal_service import (
    create_proposal,
    get_proposals,
    approve_proposal,
    reject_proposal,
)

from backend.services.queue_service import get_queue


sio = socketio.AsyncServer(
    async_mode="asgi",
    cors_allowed_origins="*",
    max_http_buffer_size=MAX_FILE_SIZE + 1024 * 1024,
)


# ==========================================
# ОБЩИЕ ФУНКЦИИ
# ==========================================

async def get_member(sid):
    code = await redis_client.get(f"sid:room:{sid}")

    if not code:
        return None, None

    username = await redis_client.hget(
        f"room:{code}:members",
        sid,
    )

    if not username:
        return None, None

    return code, username


async def check_room_owner(sid):
    code, username = await get_member(sid)

    if not code:
        return None

    is_owner = await redis_client.get(f"sid:is_owner:{sid}")

    if is_owner != "true":
        return None

    return code


async def send_chat_message(code: str, message: dict):
    chat_key = f"room:{code}:chat"

    await redis_client.rpush(
        chat_key,
        json.dumps(message, ensure_ascii=False),
    )

    await redis_client.ltrim(
        chat_key,
        -CHAT_HISTORY_LIMIT,
        -1,
    )


async def send_system_message(code: str, text: str):
    message = {
        "id": str(uuid.uuid4()),
        "type": "system",
        "username": "Система",
        "text": text,
        "timestamp": datetime.now().isoformat(timespec="seconds"),
    }

    await send_chat_message(code, message)

    await sio.emit(
        "new_message",
        message,
        room=code,
    )


async def send_room_users(code: str):
    members = await redis_client.hgetall(
        f"room:{code}:members",
    )

    await sio.emit(
        "room_users",
        list(members.values()),
        room=code,
    )

    detailed_members = [
        {
            "sid": sid,
            "username": username,
        }
        for sid, username in members.items()
    ]

    await sio.emit(
        "room_users_detailed",
        detailed_members,
        room=code,
    )


async def send_voting_update(code: str):
    state = await get_voting_state(code)

    await sio.emit(
        "voting_update",
        state,
        room=code,
    )


async def send_proposals_update(code: str):
    proposals = await get_proposals(code)

    await sio.emit(
        "proposals_update",
        proposals,
        room=code,
    )


async def send_queue_update(code: str):
    queue = await get_queue(code)

    # Поддерживаем оба названия события для совместимости
    # с предыдущими версиями клиента.
    await sio.emit("queue_update", queue, room=code)
    await sio.emit("queue_updated", queue, room=code)


# ==========================================
# ПОДКЛЮЧЕНИЕ
# ==========================================

@sio.event
async def connect(sid, environ, auth=None):
    print(f"Пользователь подключился: {sid}")


# ==========================================
# ВХОД В КОМНАТУ
# ==========================================

@sio.event
async def join_room(sid, data):
    if not isinstance(data, dict):
        data = {}

    code = str(data.get("code", "")).upper().strip()
    username = str(data.get("username", "")).strip()
    owner_token = str(data.get("owner_token", ""))

    if not code or not username:
        await sio.emit(
            "room_error",
            {"message": "Введите код комнаты и имя"},
            to=sid,
        )
        return

    if len(username) > 30:
        await sio.emit(
            "room_error",
            {"message": "Имя не должно превышать 30 символов"},
            to=sid,
        )
        return

    room_key = f"room:{code}"
    room_data = await redis_client.hgetall(room_key)

    if not room_data:
        await sio.emit(
            "room_error",
            {"message": "Комната не найдена"},
            to=sid,
        )
        return

    saved_token = room_data.get("owner_token", "")

    is_owner = (
        bool(owner_token)
        and bool(saved_token)
        and secrets.compare_digest(owner_token, saved_token)
    )

    old_room = await redis_client.get(f"sid:room:{sid}")

    if old_room:
        old_username = await redis_client.hget(
            f"room:{old_room}:members",
            sid,
        )

        await redis_client.hdel(
            f"room:{old_room}:members",
            sid,
        )

        await redis_client.delete(
            f"sid:room:{sid}",
            f"sid:is_owner:{sid}",
        )

        await sio.leave_room(sid, old_room)

        await send_room_users(old_room)
        await send_proposals_update(old_room)
        await send_queue_update(old_room)

        if old_username:
            await send_system_message(
                old_room,
                f"{old_username} покинул комнату",
            )

    await sio.enter_room(sid, code)

    await redis_client.hset(
        f"room:{code}:members",
        sid,
        username,
    )

    await redis_client.set(f"sid:room:{sid}", code)

    await redis_client.set(
        f"sid:is_owner:{sid}",
        "true" if is_owner else "false",
    )

    state = await redis_client.hgetall(room_key)
    state.pop("owner_token", None)

    if state.get("playing") == "true":
        try:
            position = float(state.get("position", 0))
            updated_at = float(state.get("updated_at", time.time()))

            position += max(0, time.time() - updated_at)
            state["position"] = str(position)

        except (ValueError, TypeError):
            pass

    await sio.emit(
        "room_joined",
        {
            "code": code,
            "username": username,
            "is_owner": is_owner,
            "state": state,
        },
        to=sid,
    )

    raw_history = await redis_client.lrange(
        f"room:{code}:chat",
        0,
        -1,
    )

    history = []

    for raw_message in raw_history:
        try:
            history.append(json.loads(raw_message))
        except (json.JSONDecodeError, TypeError):
            continue

    await sio.emit("chat_history", history, to=sid)

    await send_room_users(code)

    await send_system_message(
        code,
        f"{username} присоединился к комнате",
    )

    await sio.emit(
        "voting_update",
        await get_voting_state(code),
        to=sid,
    )

    await sio.emit(
        "proposals_update",
        await get_proposals(code),
        to=sid,
    )

    await sio.emit(
        "queue_update",
        await get_queue(code),
        to=sid,
    )

    print(
        f"{username} вошёл в комнату {code}. "
        f"Создатель: {is_owner}"
    )


# ==========================================
# ВЫХОД ИЗ КОМНАТЫ
# ==========================================

@sio.event
async def leave_room(sid):
    code, username = await get_member(sid)

    if not code:
        return

    await redis_client.hdel(
        f"room:{code}:members",
        sid,
    )

    await redis_client.delete(
        f"sid:room:{sid}",
        f"sid:is_owner:{sid}",
    )

    await sio.leave_room(sid, code)

    await send_room_users(code)
    await send_proposals_update(code)
    await send_queue_update(code)

    await send_system_message(
        code,
        f"{username} покинул комнату",
    )


# ==========================================
# ЧАТ
# ==========================================

@sio.event
async def send_message(sid, data):
    code, username = await get_member(sid)

    if not code:
        await sio.emit(
            "chat_error",
            {"message": "Сначала войди в комнату"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        data = {}

    message_text = str(data.get("text", "")).strip()

    if not message_text:
        return

    if len(message_text) > MAX_MESSAGE_LENGTH:
        await sio.emit(
            "chat_error",
            {"message": "Сообщение слишком длинное"},
            to=sid,
        )
        return

    message = {
        "id": str(uuid.uuid4()),
        "type": "user",
        "username": username,
        "text": message_text,
        "timestamp": datetime.now().isoformat(timespec="seconds"),
    }

    await send_chat_message(code, message)

    await sio.emit(
        "new_message",
        message,
        room=code,
    )


# ==========================================
# УПРАВЛЕНИЕ ПЛЕЕРОМ
# ==========================================

@sio.event
async def playback_action(sid, data):
    if not isinstance(data, dict):
        data = {}

    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "room_error",
            {
                "message": (
                    "Только создатель комнаты может управлять музыкой"
                )
            },
            to=sid,
        )
        return

    room_key = f"room:{code}"

    if not await redis_client.exists(room_key):
        return

    action = data.get("action")

    if action not in {"play", "pause", "seek", "stop"}:
        return

    track_id = (
        data.get("track_id")
        or await redis_client.hget(room_key, "track_id")
    )

    if not track_id:
        await sio.emit(
            "room_error",
            {"message": "Сначала выберите музыку"},
            to=sid,
        )
        return

    track = await get_track(track_id)

    if not track or track.get("pending") == "true":
        await sio.emit(
            "room_error",
            {"message": "Композиция не найдена или не одобрена"},
            to=sid,
        )
        return

    try:
        position = max(0, float(data.get("position", 0)))
    except (ValueError, TypeError):
        position = 0

    if action == "seek":
        playing = await redis_client.hget(room_key, "playing")
        playing = playing == "true"
    else:
        playing = action == "play"

    if action == "stop":
        playing = False
        position = 0

    updated_at = time.time()

    track_type = track.get("track_type", "mp3")
    youtube_id = track.get("youtube_id", "")

    await redis_client.hset(
        room_key,
        mapping={
            "track_id": track_id,
            "track_url": track.get("url", ""),
            "track_title": track.get("title", "Без названия"),
            "track_type": track_type,
            "youtube_id": youtube_id,
            "playing": str(playing).lower(),
            "position": str(position),
            "updated_at": str(updated_at),
        },
    )

    await sio.emit(
        "playback_changed",
        {
            "action": action,
            "track_id": track_id,
            "track_url": track.get("url", ""),
            "track_title": track.get("title", "Без названия"),
            "track_type": track_type,
            "youtube_id": youtube_id,
            "playing": playing,
            "position": position,
            "updated_at": updated_at,
        },
        room=code,
    )


# ==========================================
# УДАЛЕНИЕ КОМПОЗИЦИИ ИЗ БИБЛИОТЕКИ
# ==========================================

@sio.event
async def track_delete(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "track_delete_result",
            {
                "success": False,
                "message": "Удалять композиции может только создатель комнаты",
            },
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        return

    track = await get_track(track_id)

    if not track or track.get("pending") == "true":
        await sio.emit(
            "track_delete_result",
            {
                "success": False,
                "message": "Композиция не найдена",
            },
            to=sid,
        )
        return

    room_key = f"room:{code}"

    await redis_client.lrem(
        f"room:{code}:queue",
        0,
        track_id,
    )

    deleted = await delete_track(track_id)

    if not deleted:
        await sio.emit(
            "track_delete_result",
            {
                "success": False,
                "message": "Не удалось удалить композицию",
            },
            to=sid,
        )
        return

    await remove_candidate(code, track_id)

    current_track_id = await redis_client.hget(
        room_key,
        "track_id",
    )

    if isinstance(current_track_id, bytes):
        current_track_id = current_track_id.decode()

    if current_track_id == track_id:
        await redis_client.hset(
            room_key,
            mapping={
                "track_id": "",
                "track_url": "",
                "track_title": "",
                "track_type": "",
                "youtube_id": "",
                "playing": "false",
                "position": "0",
                "updated_at": str(time.time()),
            },
        )

        await sio.emit(
            "playback_changed",
            {
                "action": "stop",
                "track_id": track_id,
                "track_url": "",
                "track_title": "",
                "track_type": "",
                "youtube_id": "",
                "playing": False,
                "position": 0,
                "updated_at": time.time(),
            },
            room=code,
        )

    await sio.emit(
        "track_removed",
        {"track_id": track_id},
        room=code,
    )

    await sio.emit(
        "tracks_updated",
        await get_all_tracks(),
        room=code,
    )

    await send_queue_update(code)
    await send_voting_update(code)

    await sio.emit(
        "track_delete_result",
        {
            "success": True,
            "message": "Композиция удалена из библиотеки",
        },
        to=sid,
    )

    await send_system_message(
        code,
        f"Композиция «{track.get('title', 'Без названия')}» удалена из библиотеки",
    )


# ==========================================
# ПРЕДЛОЖЕНИЯ ИЗ БИБЛИОТЕКИ
# ==========================================

@sio.event
async def proposal_create(sid, data):
    code, username = await get_member(sid)

    if not code:
        await sio.emit(
            "proposal_error",
            {"message": "Сначала войдите в комнату"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        await sio.emit(
            "proposal_error",
            {"message": "Не выбрана композиция"},
            to=sid,
        )
        return

    proposal = await create_proposal(
        code,
        track_id,
        sid,
        username,
    )

    if not proposal:
        await sio.emit(
            "proposal_error",
            {"message": "Композиция не найдена"},
            to=sid,
        )
        return

    await send_proposals_update(code)

    await send_system_message(
        code,
        f"{username} предложил композицию: {proposal['title']}",
    )


@sio.event
async def proposal_get(sid, data=None):
    code, username = await get_member(sid)

    if not code:
        return

    await sio.emit(
        "proposals_update",
        await get_proposals(code),
        to=sid,
    )


# ==========================================
# ЗАГРУЗКА MP3 КАК ПРЕДЛОЖЕНИЯ
# ==========================================

@sio.event
async def track_upload_proposal(sid, data):
    code, username = await get_member(sid)

    if not code:
        await sio.emit(
            "proposal_error",
            {"message": "Сначала войдите в комнату"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    filename = str(data.get("filename", "")).strip()
    content = data.get("content")

    if not filename.lower().endswith(".mp3"):
        await sio.emit(
            "proposal_error",
            {"message": "Можно загружать только MP3-файлы"},
            to=sid,
        )
        return

    filename = Path(filename).name

    if not isinstance(content, (bytes, bytearray)):
        await sio.emit(
            "proposal_error",
            {"message": "Некорректный файл"},
            to=sid,
        )
        return

    content = bytes(content)

    if not content:
        await sio.emit(
            "proposal_error",
            {"message": "Файл пустой"},
            to=sid,
        )
        return

    if len(content) > MAX_FILE_SIZE:
        await sio.emit(
            "proposal_error",
            {"message": "Максимальный размер файла — 30 МБ"},
            to=sid,
        )
        return

    track = None

    try:
        track = await save_pending_track(
            filename,
            content,
            username,
        )

        proposal = await create_proposal(
            code,
            track["id"],
            sid,
            username,
            is_uploaded=True,
        )

        if not proposal:
            await delete_pending_track(track["id"])

            await sio.emit(
                "proposal_error",
                {"message": "Не удалось создать предложение"},
                to=sid,
            )
            return

        await send_proposals_update(code)

        await send_system_message(
            code,
            f"{username} загрузил и предложил композицию: {proposal['title']}",
        )

        await sio.emit(
            "track_upload_result",
            {
                "success": True,
                "message": (
                    "Композиция загружена и отправлена на рассмотрение"
                ),
                "track": track,
                "proposal": proposal,
            },
            to=sid,
        )

    except Exception as error:
        print(f"Ошибка загрузки музыки: {error}")

        if track:
            await delete_pending_track(track["id"])

        await sio.emit(
            "proposal_error",
            {"message": "Ошибка при загрузке композиции"},
            to=sid,
        )


# ==========================================
# ПРЕДЛОЖЕНИЕ YOUTUBE
# ==========================================

@sio.event
async def youtube_proposal_create(sid, data):
    code, username = await get_member(sid)

    if not code:
        await sio.emit(
            "proposal_error",
            {"message": "Сначала войдите в комнату"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    url = str(data.get("url", "")).strip()
    title = str(data.get("title", "")).strip()

    if not url:
        await sio.emit(
            "proposal_error",
            {"message": "Укажите ссылку на YouTube"},
            to=sid,
        )
        return

    track = None

    try:
        track = await save_youtube_track(
            url,
            title,
            username,
        )

        proposal = await create_proposal(
            code,
            track["id"],
            sid,
            username,
            is_uploaded=True,
        )

        if not proposal:
            await delete_pending_track(track["id"])

            await sio.emit(
                "proposal_error",
                {"message": "Не удалось создать предложение"},
                to=sid,
            )
            return

        await send_proposals_update(code)

        await send_system_message(
            code,
            f"{username} предложил YouTube-композицию: {proposal['title']}",
        )

        await sio.emit(
            "youtube_proposal_result",
            {
                "success": True,
                "message": (
                    "YouTube-композиция отправлена на рассмотрение"
                ),
                "proposal": proposal,
            },
            to=sid,
        )

    except ValueError as error:
        await sio.emit(
            "proposal_error",
            {"message": str(error)},
            to=sid,
        )

    except Exception as error:
        print(f"YouTube proposal error: {error}")

        if track:
            await delete_pending_track(track["id"])

        await sio.emit(
            "proposal_error",
            {"message": "Ошибка при отправке YouTube-ссылки"},
            to=sid,
        )


# ==========================================
# ОДОБРЕНИЕ И ОТКЛОНЕНИЕ ПРЕДЛОЖЕНИЙ
# ==========================================

@sio.event
async def proposal_approve(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "proposal_error",
            {"message": "Только создатель может одобрять предложения"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    proposal_id = str(data.get("proposal_id", "")).strip()

    if not proposal_id:
        return

    proposal = await approve_proposal(code, proposal_id)

    if not proposal:
        await sio.emit(
            "proposal_error",
            {"message": "Предложение не найдено или уже обработано"},
            to=sid,
        )
        return

    success = await add_candidate(
        code,
        proposal["track_id"],
    )

    if not success:
        await sio.emit(
            "proposal_error",
            {"message": "Не удалось добавить композицию в голосование"},
            to=sid,
        )
        return

    await send_proposals_update(code)
    await send_voting_update(code)
    await sio.emit(
        "tracks_updated",
        await get_all_tracks(),
    )

    await send_system_message(
        code,
        f"Создатель добавил в голосование: {proposal['title']}",
    )


@sio.event
async def proposal_reject(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "proposal_error",
            {"message": "Только создатель может отклонять предложения"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    proposal_id = str(data.get("proposal_id", "")).strip()

    if not proposal_id:
        return

    proposal = await reject_proposal(code, proposal_id)

    if not proposal:
        await sio.emit(
            "proposal_error",
            {"message": "Предложение не найдено или уже обработано"},
            to=sid,
        )
        return

    await send_proposals_update(code)

    await send_system_message(
        code,
        f"Создатель отклонил предложение: {proposal['title']}",
    )


# ==========================================
# УДАЛЕНИЕ УЧАСТНИКОВ
# ==========================================

@sio.event
async def kick_member(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "room_error",
            {"message": "Только создатель может удалять участников"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    target_sid = str(data.get("target_sid", "")).strip()

    if not target_sid or target_sid == sid:
        return

    target_username = await redis_client.hget(
        f"room:{code}:members",
        target_sid,
    )

    if not target_username:
        await sio.emit(
            "room_error",
            {"message": "Участник не найден"},
            to=sid,
        )
        return

    target_is_owner = await redis_client.get(
        f"sid:is_owner:{target_sid}",
    )

    if target_is_owner == "true":
        await sio.emit(
            "room_error",
            {"message": "Нельзя исключить создателя комнаты"},
            to=sid,
        )
        return

    await redis_client.hdel(
        f"room:{code}:members",
        target_sid,
    )

    await redis_client.delete(
        f"sid:room:{target_sid}",
        f"sid:is_owner:{target_sid}",
    )

    await sio.emit(
        "kicked",
        {"message": "Создатель исключил вас из комнаты"},
        to=target_sid,
    )

    await sio.leave_room(target_sid, code)
    await sio.disconnect(target_sid)

    await send_room_users(code)

    await send_system_message(
        code,
        f"{target_username} был исключён из комнаты",
    )


# ==========================================
# ГОЛОСОВАНИЕ
# ==========================================

@sio.event
async def voting_get_state(sid, data=None):
    code, username = await get_member(sid)

    if not code:
        return

    await sio.emit(
        "voting_update",
        await get_voting_state(code),
        to=sid,
    )


@sio.event
async def voting_add_candidate(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "voting_error",
            {"message": "Только создатель может добавлять композиции"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        return

    success = await add_candidate(code, track_id)

    if not success:
        await sio.emit(
            "voting_error",
            {"message": "Композиция не найдена"},
            to=sid,
        )
        return

    await send_voting_update(code)


@sio.event
async def voting_remove_candidate(sid, data):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "voting_error",
            {"message": "Только создатель может удалять композиции"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        return

    await remove_candidate(code, track_id)
    await send_voting_update(code)


@sio.event
async def voting_start(sid, data=None):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "voting_error",
            {"message": "Только создатель может начать голосование"},
            to=sid,
        )
        return

    success = await start_voting(code)

    if not success:
        await sio.emit(
            "voting_error",
            {"message": "Добавьте хотя бы одну композицию"},
            to=sid,
        )
        return

    await send_voting_update(code)


@sio.event
async def voting_close(sid, data=None):
    code = await check_room_owner(sid)

    if not code:
        await sio.emit(
            "voting_error",
            {"message": "Только создатель может завершить голосование"},
            to=sid,
        )
        return

    await close_voting(code)
    await send_voting_update(code)


@sio.event
async def voting_vote(sid, data):
    code, username = await get_member(sid)

    if not code:
        await sio.emit(
            "voting_error",
            {"message": "Сначала войдите в комнату"},
            to=sid,
        )
        return

    if not isinstance(data, dict):
        return

    track_id = str(data.get("track_id", "")).strip()

    if not track_id:
        return

    result = await cast_vote(code, sid, track_id)

    if not result["success"]:
        await sio.emit(
            "voting_error",
            {"message": result["message"]},
            to=sid,
        )
        return

    await send_voting_update(code)


# ==========================================
# ОТКЛЮЧЕНИЕ
# ==========================================

@sio.event
async def disconnect(sid):
    code, username = await get_member(sid)

    if code:
        await redis_client.hdel(
            f"room:{code}:members",
            sid,
        )

        await redis_client.delete(
            f"sid:room:{sid}",
            f"sid:is_owner:{sid}",
        )

        await send_room_users(code)
        await send_proposals_update(code)
        await send_queue_update(code)

        if username:
            await send_system_message(
                code,
                f"{username} отключился от комнаты",
            )

    print(f"Пользователь отключился: {sid}")
