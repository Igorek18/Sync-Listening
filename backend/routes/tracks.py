from fastapi import APIRouter, UploadFile, File, HTTPException

from backend.config import MAX_FILE_SIZE
from backend.services.track_service import (
    save_track,
    get_all_tracks,
)
from backend.socket_events import sio


router = APIRouter(
    prefix="/api/tracks",
    tags=["Музыка"],
)


@router.post("")
async def upload_track(file: UploadFile = File(...)):
    if not file.filename or not file.filename.lower().endswith(".mp3"):
        raise HTTPException(
            status_code=400,
            detail="Можно загружать только MP3-файлы",
        )

    try:
        content = await file.read(MAX_FILE_SIZE + 1)

        if len(content) > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=413,
                detail="Файл слишком большой. Максимум 30 МБ",
            )

        if not content:
            raise HTTPException(
                status_code=400,
                detail="Файл пустой",
            )

        # HTTP-загрузка не привязана к конкретному участнику комнаты.
        result = await save_track(
            file.filename,
            content,
            "Общая библиотека",
        )

        await sio.emit(
            "tracks_updated",
            await get_all_tracks(),
        )

        return result

    finally:
        await file.close()


@router.get("")
async def get_tracks():
    return await get_all_tracks()