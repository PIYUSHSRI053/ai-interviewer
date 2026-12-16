"""MongoDB connection (Motor, async). Collections: users, interviews."""
from .config import settings

_client = None
_db = None


def get_db():
    global _client, _db
    if _db is None:
        if settings.MONGODB_URI.startswith("mongomock"):
            from mongomock_motor import AsyncMongoMockClient
            _client = AsyncMongoMockClient()
        else:
            from motor.motor_asyncio import AsyncIOMotorClient
            _client = AsyncIOMotorClient(settings.MONGODB_URI)
        _db = _client[settings.MONGODB_DB]
    return _db


async def init_indexes():
    db = get_db()
    await db.users.create_index("email", unique=True)
    await db.interviews.create_index([("user_id", 1), ("created_at", -1)])
