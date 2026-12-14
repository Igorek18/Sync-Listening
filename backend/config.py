from pathlib import Path


# Корневая папка проекта SyncListening
BASE_DIR = Path(__file__).resolve().parent.parent

# Папки проекта
MUSIC_DIR = BASE_DIR / "music"
STATIC_DIR = BASE_DIR / "static"

# Создаём папки, если их ещё нет
MUSIC_DIR.mkdir(exist_ok=True)
STATIC_DIR.mkdir(exist_ok=True)


# Подключение к Memurai
REDIS_URL = "redis://localhost:6379/0"


# Музыкальная библиотека
TRACKS_KEY = "tracks:list"

MAX_FILE_SIZE = 30 * 1024 * 1024  # 30 МБ


# Настройки чата
CHAT_HISTORY_LIMIT = 100
MAX_MESSAGE_LENGTH = 500