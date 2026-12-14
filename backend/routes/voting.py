
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend.services.voting_service import (
    add_candidate,
    remove_candidate,
    start_voting,
    close_voting,
    get_voting_state
)

router = APIRouter(
    prefix="/api/rooms/{code}/voting",
    tags=["Голосование"]
)


class TrackRequest(BaseModel):
    track_id: str


@router.post("/candidates")
async def add_candidate_route(code: str, data: TrackRequest):
    result = await add_candidate(code, data.track_id)

    if not result:
        raise HTTPException(404, "Композиция не найдена")

    return {"success": True, "message": "Композиция добавлена"}


@router.delete("/candidates/{track_id}")
async def remove_candidate_route(code: str, track_id: str):
    await remove_candidate(code, track_id)

    return {"success": True, "message": "Композиция удалена"}


@router.post("/start")
async def start_voting_route(code: str):
    result = await start_voting(code)

    if not result:
        raise HTTPException(
            400,
            "Нельзя начать голосование: нет комнаты или кандидатов"
        )

    return {"success": True, "message": "Голосование началось"}


@router.post("/close")
async def close_voting_route(code: str):
    await close_voting(code)

    return {"success": True, "message": "Голосование завершено"}


@router.get("")
async def get_voting_route(code: str):
    return await get_voting_state(code)
