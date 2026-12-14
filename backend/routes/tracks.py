
from fastapi import APIRouter, UploadFile, File, HTTPException

from backend.config import MAX_FILE_SIZE
from backend.services.track_service import (
    save_track,
    get_all_tracks
)


router = APIRouter(
    prefix="/api/tracks",
    tags=["Музыка"]
)


# ==========================================
# ЗАГРУЗКА МУЗЫКИ
# ==========================================

@router.post("")
async def upload_track(file: UploadFile = File(...)):

    if not file.filename or not file.filename.lower().endswith(".mp3"):
        raise HTTPException(
            status_code=400,
            detail="Можно загружать только MP3-файлы"
        )

    try:
        content = await file.read(MAX_FILE_SIZE + 1)

        if len(content) > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=413,
                detail="Файл слишком большой. Максимум 30 МБ"
            )

        if not content:
            raise HTTPException(
                status_code=400,
                detail="Файл пустой"
            )

        result = await save_track(
            original_filename=file.filename,
            content=content
        )

        return result

    finally:
        await file.close()


# ==========================================
# ПОЛУЧЕНИЕ БИБЛИОТЕКИ
# ==========================================

@router.get("")
async def get_tracks():

    return await get_all_tracks()
