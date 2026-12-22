
import re
import uuid
from pathlib import Path
from urllib.parse import urlparse, parse_qs

from backend.config import MUSIC_DIR, TRACKS_KEY
from backend.redis_client import redis_client


YOUTUBE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{11}$")


def extract_youtube_id(url: str) -> str:
    """Извлекает ID видео из поддерживаемых ссылок YouTube."""

    raw_url = str(url or "").strip()

    if not raw_url:
        raise ValueError("Укажи ссылку на YouTube.")

    if "://" not in raw_url:
        raw_url = "https://" + raw_url

    parsed = urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    parts = [part for part in parsed.path.split("/") if part]

    youtube_id = None

    if host in {"youtu.be", "www.youtu.be"}:
        if parts:
            youtube_id = parts[0]

    elif host in {
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
    }:
        if parsed.path == "/watch":
            youtube_id = parse_qs(parsed.query).get("v", [None])[0]

        elif len(parts) >= 2 and parts[0] in {
            "shorts",
            "embed",
            "live",
        }:
            youtube_id = parts[1]

    if not youtube_id or not YOUTUBE_ID_PATTERN.fullmatch(youtube_id):
        raise ValueError("Некорректная ссылка YouTube.")

    return youtube_id


async def save_track(filename: str, content: bytes, username: str):
    """Сохраняет обычную MP3-композицию в библиотеку."""

    if not content:
        raise ValueError("Файл пустой.")

    MUSIC_DIR.mkdir(parents=True, exist_ok=True)

    track_id = uuid.uuid4().hex
    safe_filename = Path(filename).name
    extension = Path(safe_filename).suffix.lower()

    if extension != ".mp3":
        raise ValueError("Поддерживаются только MP3-файлы.")

    stored_filename = f"{track_id}.mp3"
    file_path = MUSIC_DIR / stored_filename
    file_path.write_bytes(content)

    track = {
        "id": track_id,
        "title": Path(safe_filename).stem,
        "filename": stored_filename,
        "url": f"/music/{stored_filename}",
        "track_type": "mp3",
        "youtube_id": "",
        "username": username,
        "pending": "false",
    }

    try:
        await redis_client.hset(
            f"track:{track_id}",
            mapping=track,
        )
        await redis_client.rpush(TRACKS_KEY, track_id)
    except Exception:
        file_path.unlink(missing_ok=True)
        raise

    return track


async def save_pending_track(
    filename: str,
    content: bytes,
    username: str,
):
    """Сохраняет MP3 как ожидающее одобрения предложение."""

    if not content:
        raise ValueError("Файл пустой.")

    MUSIC_DIR.mkdir(parents=True, exist_ok=True)

    track_id = uuid.uuid4().hex
    safe_filename = Path(filename).name

    if Path(safe_filename).suffix.lower() != ".mp3":
        raise ValueError("Поддерживаются только MP3-файлы.")

    stored_filename = f"{track_id}.mp3"
    file_path = MUSIC_DIR / stored_filename
    file_path.write_bytes(content)

    track = {
        "id": track_id,
        "title": Path(safe_filename).stem,
        "filename": stored_filename,
        "url": f"/music/{stored_filename}",
        "track_type": "mp3",
        "youtube_id": "",
        "username": username,
        "pending": "true",
    }

    try:
        await redis_client.hset(
            f"track:{track_id}",
            mapping=track,
        )
    except Exception:
        file_path.unlink(missing_ok=True)
        raise

    return track


async def save_youtube_track(
    url: str,
    title: str,
    username: str,
):
    """Создаёт ожидающее одобрения YouTube-предложение."""

    youtube_id = extract_youtube_id(url)

    title = str(title or "").strip()

    if not title:
        title = f"YouTube — {youtube_id}"

    if len(title) > 150:
        raise ValueError("Название композиции слишком длинное.")

    track_id = uuid.uuid4().hex

    track = {
        "id": track_id,
        "title": title,
        "filename": "",
        "url": f"https://www.youtube.com/watch?v={youtube_id}",
        "track_type": "youtube",
        "youtube_id": youtube_id,
        "username": username,
        "pending": "true",
    }

    await redis_client.hset(
        f"track:{track_id}",
        mapping=track,
    )

    return track


async def publish_pending_track(track_id: str):
    """Публикует ожидающий MP3 в общей библиотеке."""

    track = await get_track(track_id)

    if not track or track.get("track_type") == "youtube":
        return None

    await redis_client.hset(
        f"track:{track_id}",
        "pending",
        "false",
    )

    await redis_client.rpush(TRACKS_KEY, track_id)

    track["pending"] = "false"
    return track


async def publish_pending_youtube_track(track_id: str):
    """Публикует ожидающий YouTube-трек."""

    track = await get_track(track_id)

    if not track or track.get("track_type") != "youtube":
        return None

    await redis_client.hset(
        f"track:{track_id}",
        "pending",
        "false",
    )

    await redis_client.rpush(TRACKS_KEY, track_id)

    track["pending"] = "false"
    return track


async def delete_pending_track(track_id: str):
    """Удаляет временный трек, который ещё не был одобрен."""

    if not track_id:
        return False

    track = await get_track(track_id)

    if not track:
        return False

    if track.get("pending") != "true":
        return False

    file_path = await get_track_path(track_id)

    if file_path and file_path.exists():
        file_path.unlink(missing_ok=True)

    await redis_client.delete(f"track:{track_id}")
    await redis_client.lrem(TRACKS_KEY, 0, track_id)

    return True


async def get_all_tracks():
    """Возвращает опубликованные композиции библиотеки."""

    track_ids = await redis_client.lrange(TRACKS_KEY, 0, -1)

    result = []

    for track_id in track_ids:
        track = await get_track(track_id)

        if not track:
            continue

        if track.get("pending") == "true":
            continue

        result.append(track)

    return result


async def get_track(track_id: str):
    """Получает композицию по ID."""

    if not track_id:
        return None

    raw_track = await redis_client.hgetall(f"track:{track_id}")

    if not raw_track:
        return None

    track = {
        key.decode() if isinstance(key, bytes) else key:
        value.decode() if isinstance(value, bytes) else value
        for key, value in raw_track.items()
    }

    track.setdefault("track_type", "mp3")
    track.setdefault("youtube_id", "")

    if track.get("track_type") == "youtube":
        youtube_id = track.get("youtube_id", "")

        if not YOUTUBE_ID_PATTERN.fullmatch(youtube_id):
            return None

        return track

    filename = track.get("filename")

    if not filename:
        return None

    file_path = MUSIC_DIR / Path(filename).name

    if not file_path.is_file():
        return None

    return track


async def get_track_path(track_id: str):
    """Возвращает путь к MP3-файлу. Для YouTube возвращает None."""

    track = await get_track(track_id)

    if not track or track.get("track_type") == "youtube":
        return None

    filename = track.get("filename")

    if not filename:
        return None

    return MUSIC_DIR / Path(filename).name


async def remove_track_record(track_id: str):
    """Удаляет ID композиции из списка библиотеки."""

    await redis_client.lrem(TRACKS_KEY, 0, track_id)


async def delete_track(track_id: str):
    """Удаляет композицию из библиотеки и с диска, если это MP3."""

    if not track_id:
        return False

    track = await get_track(track_id)

    if not track:
        return False

    file_path = await get_track_path(track_id)

    if file_path and file_path.exists():
        file_path.unlink(missing_ok=True)

    await redis_client.lrem(TRACKS_KEY, 0, track_id)
    await redis_client.delete(f"track:{track_id}")

    return True
