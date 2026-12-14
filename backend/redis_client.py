from redis.asyncio import Redis

from backend.config import REDIS_URL


# Создаём подключение к Memurai
redis_client = Redis.from_url(
    REDIS_URL,
    decode_responses=True
)


async def check_connection():
    """Проверяет подключение к Memurai."""
    await redis_client.ping()
    print("Memurai подключен!")


async def close_connection():
    """Закрывает подключение к Memurai."""
    await redis_client.aclose()