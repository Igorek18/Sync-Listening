
import uuid
from pathlib import Path

from backend.config import MUSIC_DIR, TRACKS_KEY
from backend.redis_client import redis_client


def get_track_path(filename: str):
    """Возвращает безопасный путь к MP3-файлу."""
    music_dir = Path(MUSIC_DIR).resolve()
    file_path = (music_dir / filename).resolve()

    if file_path.parent != music_dir:
        return None

    return file_path


async def remove_track_record(track_id: str, filename=None):
    """Удаляет файл и запись композиции из Memurai."""
    if filename:
        file_path = get_track_path(filename)

        if file_path and file_path.is_file():
            file_path.unlink()

    await redis_client.lrem(TRACKS_KEY, 0, track_id)
    await redis_client.delete(f"track:{track_id}")


async def save_track(original_filename: str, content: bytes):
    """Сохраняет MP3 сразу в общую библиотеку."""
    track_id = str(uuid.uuid4())
    filename = f"{track_id}.mp3"
    file_path = get_track_path(filename)

    if file_path is None:
        raise ValueError("Некорректный путь к музыкальному файлу")

    title = Path(original_filename).stem
    url = f"/music/{filename}"

    file_path.parent.mkdir(parents=True, exist_ok=True)
    file_path.write_bytes(content)

    try:
        await redis_client.hset(
            f"track:{track_id}",
            mapping={
                "id": track_id,
                "title": title,
                "filename": filename,
                "url": url,
                "pending": "false"
            }
        )

        await redis_client.rpush(TRACKS_KEY, track_id)

    except Exception:
        file_path.unlink(missing_ok=True)
        await redis_client.delete(f"track:{track_id}")
        await redis_client.lrem(TRACKS_KEY, 0, track_id)
        raise

    return {
        "id": track_id,
        "title": title,
        "filename": filename,
        "url": url
    }


async def save_pending_track(original_filename: str, content: bytes):
    """Сохраняет MP3 как временное предложение, не добавляя его в библиотеку."""
    track_id = str(uuid.uuid4())
    filename = f"pending_{track_id}.mp3"
    file_path = get_track_path(filename)

    if file_path is None:
        raise ValueError("Некорректный путь к музыкальному файлу")

    title = Path(original_filename).stem
    url = f"/music/{filename}"

    file_path.parent.mkdir(parents=True, exist_ok=True)
    file_path.write_bytes(content)

    try:
        await redis_client.hset(
            f"track:{track_id}",
            mapping={
                "id": track_id,
                "title": title,
                "filename": filename,
                "url": url,
                "pending": "true"
            }
        )

    except Exception:
        file_path.unlink(missing_ok=True)
        await redis_client.delete(f"track:{track_id}")
        raise

    return {
        "id": track_id,
        "title": title,
        "filename": filename,
        "url": url,
        "pending": True
    }


async def publish_pending_track(track_id: str):
    """Переносит временный трек в общую библиотеку после одобрения."""
    track = await redis_client.hgetall(f"track:{track_id}")

    if not track:
        return None

    if track.get("pending") != "true":
        return track

    old_filename = track.get("filename")
    old_path = get_track_path(old_filename) if old_filename else None

    if not old_path or not old_path.is_file():
        return None

    new_filename = f"{track_id}.mp3"
    new_path = get_track_path(new_filename)

    if not new_path:
        return None

    if new_path.exists():
        return None

    old_path.rename(new_path)

    new_url = f"/music/{new_filename}"

    try:
        await redis_client.hset(
            f"track:{track_id}",
            mapping={
                "filename": new_filename,
                "url": new_url,
                "pending": "false"
            }
        )

        await redis_client.rpush(TRACKS_KEY, track_id)

    except Exception:
        if new_path.exists():
            new_path.rename(old_path)
        raise

    return {
        **track,
        "filename": new_filename,
        "url": new_url,
        "pending": "false"
    }


async def delete_pending_track(track_id: str):
    """Удаляет только временный трек, который ещё не опубликован."""
    track = await redis_client.hgetall(f"track:{track_id}")

    if not track:
        return False

    if track.get("pending") != "true":
        return False

    await remove_track_record(
        track_id,
        track.get("filename")
    )

    return True


async def get_all_tracks():
    """Возвращает общую библиотеку и очищает записи без файлов."""
    track_ids = await redis_client.lrange(
        TRACKS_KEY, 0, -1
    )

    tracks = []

    for track_id in track_ids:
        track = await redis_client.hgetall(f"track:{track_id}")

        if not track:
            await redis_client.lrem(TRACKS_KEY, 0, track_id)
            continue

        if track.get("pending") == "true":
            await redis_client.lrem(TRACKS_KEY, 0, track_id)
            continue

        filename = track.get("filename")
        file_path = get_track_path(filename) if filename else None

        if not file_path or not file_path.is_file():
            await remove_track_record(track_id, filename)
            continue

        tracks.append(track)

    return tracks


async def get_track(track_id: str):
    """Возвращает композицию, если её MP3-файл существует."""
    track = await redis_client.hgetall(f"track:{track_id}")

    if not track:
        return None

    filename = track.get("filename")
    file_path = get_track_path(filename) if filename else None

    if not file_path or not file_path.is_file():
        await remove_track_record(track_id, filename)
        return None

    return track


async def delete_track(track_id: str):
    """Полностью удаляет композицию из общей библиотеки."""
    track = await redis_client.hgetall(f"track:{track_id}")

    if not track:
        await redis_client.lrem(TRACKS_KEY, 0, track_id)
        return False

    if track.get("pending") == "true":
        return False

    await remove_track_record(
        track_id,
        track.get("filename")
    )

    return True
