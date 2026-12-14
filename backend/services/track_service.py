
import uuid
from pathlib import Path

from backend.config import MUSIC_DIR, TRACKS_KEY
from backend.redis_client import redis_client


async def save_track(original_filename: str, content: bytes):
    """Сохраняет MP3-файл и его информацию в Memurai."""

    track_id = str(uuid.uuid4())
    filename = f"{track_id}.mp3"

    file_path = MUSIC_DIR / filename

    title = Path(original_filename).stem
    url = f"/music/{filename}"

    # Сохраняем сам музыкальный файл
    file_path.write_bytes(content)

    try:
        # Сохраняем информацию о композиции
        await redis_client.hset(
            f"track:{track_id}",
            mapping={
                "id": track_id,
                "title": title,
                "filename": filename,
                "url": url
            }
        )

        # Добавляем композицию в общую библиотеку
        await redis_client.rpush(
            TRACKS_KEY,
            track_id
        )

    except Exception:
        file_path.unlink(missing_ok=True)

        await redis_client.delete(
            f"track:{track_id}"
        )

        raise

    return {
        "id": track_id,
        "title": title,
        "filename": filename,
        "url": url
    }


async def get_all_tracks():
    """Возвращает все композиции из музыкальной библиотеки."""

    track_ids = await redis_client.lrange(
        TRACKS_KEY,
        0,
        -1
    )

    tracks = []

    for track_id in track_ids:
        track = await redis_client.hgetall(
            f"track:{track_id}"
        )

        if track:
            tracks.append(track)

    return tracks


async def get_track(track_id: str):
    """Возвращает информацию об одной композиции."""

    track = await redis_client.hgetall(
        f"track:{track_id}"
    )

    if not track:
        return None

    return track
