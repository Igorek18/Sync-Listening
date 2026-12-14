
from contextlib import asynccontextmanager

import socketio

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

from backend.config import MUSIC_DIR, STATIC_DIR
from backend.redis_client import check_connection, close_connection

from backend.routes.tracks import router as tracks_router
from backend.routes.rooms import router as rooms_router
from backend.routes.voting import router as voting_router

from backend.socket_events import sio
import backend.queue_events


# ==========================================
# ЖИЗНЕННЫЙ ЦИКЛ ПРИЛОЖЕНИЯ
# ==========================================

@asynccontextmanager
async def lifespan(app: FastAPI):
    await check_connection()
    yield
    await close_connection()


# ==========================================
# FASTAPI
# ==========================================

fastapi_app = FastAPI(lifespan=lifespan)


# ==========================================
# HTTP МАРШРУТЫ
# ==========================================

fastapi_app.include_router(tracks_router)
fastapi_app.include_router(rooms_router)
fastapi_app.include_router(voting_router)


@fastapi_app.get("/api/health")
async def health():
    return {"status": "ok"}


# ==========================================
# ГЛАВНАЯ СТРАНИЦА
# ==========================================

@fastapi_app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


# ==========================================
# СТАТИЧЕСКИЕ ФАЙЛЫ
# ==========================================

fastapi_app.mount(
    "/music",
    StaticFiles(directory=str(MUSIC_DIR)),
    name="music"
)

fastapi_app.mount(
    "/static",
    StaticFiles(directory=str(STATIC_DIR)),
    name="static"
)


# ==========================================
# ОБЩЕЕ ASGI-ПРИЛОЖЕНИЕ
# ==========================================

app = socketio.ASGIApp(
    sio,
    other_asgi_app=fastapi_app
)
