
import secrets
import string
import time

from datetime import datetime

from backend.redis_client import redis_client


async def generate_room_code():
    """Генерирует уникальный шестизначный код комнаты."""

    alphabet = string.ascii_uppercase + string.digits

    while True:
        code = "".join(secrets.choice(alphabet) for _ in range(6))

        if not await redis_client.exists(f"room:{code}"):
            return code


async def create_room():
    """Создаёт комнату и возвращает её код и токен владельца."""

    code = await generate_room_code()
    owner_token = secrets.token_urlsafe(32)

    await redis_client.hset(
        f"room:{code}",
        mapping={
            "code": code,
            "owner_token": owner_token,
            "created_at": datetime.now().isoformat(),
            "track_id": "",
            "track_url": "",
            "track_title": "",
            "playing": "false",
            "position": "0",
            "updated_at": str(time.time())
        }
    )

    return {
        "code": code,
        "owner_token": owner_token,
        "message": "Комната создана"
    }


async def get_room(code: str):
    """Получает информацию о комнате без секретного токена."""

    room = await redis_client.hgetall(f"room:{code.upper()}")

    if not room:
        return None

    room.pop("owner_token", None)

    return room
