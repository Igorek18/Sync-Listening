
from fastapi import APIRouter, HTTPException

from backend.services.room_service import create_room, get_room


router = APIRouter(prefix="/api/rooms", tags=["Комнаты"])


@router.post("")
async def create_room_route():
    return await create_room()


@router.get("/{code}")
async def get_room_route(code: str):
    room = await get_room(code)

    if not room:
        raise HTTPException(
            status_code=404,
            detail="Комната не найдена"
        )

    return room
