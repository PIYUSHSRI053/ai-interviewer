from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from ..auth import create_token, current_user, hash_password, verify_password
from ..db import get_db

router = APIRouter(prefix="/api/auth", tags=["auth"])


class RegisterIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class DemoIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    first_name: str = Field(min_length=1, max_length=39)
    last_name: str = Field(min_length=1, max_length=39)


def public_user(u: dict) -> dict:
    return {"id": str(u["_id"]), "name": u["name"], "email": u["email"], "created_at": u["created_at"]}


@router.post("/register")
async def register(body: RegisterIn):
    db = get_db()
    doc = {
        "name": body.name.strip(),
        "email": body.email.lower(),
        "password_hash": hash_password(body.password),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        res = await db.users.insert_one(doc)
    except DuplicateKeyError:
        raise HTTPException(409, "An account with this email already exists. Try signing in.")
    if await db.users.count_documents({"email": doc["email"]}) > 1:  # mongomock has no unique index
        await db.users.delete_one({"_id": res.inserted_id})
        raise HTTPException(409, "An account with this email already exists. Try signing in.")
    doc["_id"] = res.inserted_id
    return {"token": create_token(str(res.inserted_id)), "user": public_user(doc)}


@router.post("/login")
async def login(body: LoginIn):
    user = await get_db().users.find_one({"email": body.email.lower()})
    if not user or not verify_password(body.password, user["password_hash"]):
        raise HTTPException(401, "Incorrect email or password.")
    return {"token": create_token(str(user["_id"])), "user": public_user(user)}


@router.post("/demo")
async def demo(body: DemoIn):
    """Continue without login: creates a numbered demo user, demoid<number>@demo.com."""
    db = get_db()
    while True:
        counter = await db.counters.find_one_and_update(
            {"_id": "demo_user"}, {"$inc": {"value": 1}}, upsert=True, return_document=ReturnDocument.AFTER)
        email = f"demoid{counter['value']}@demo.com"
        if await db.users.find_one({"email": email}):
            continue  # someone registered this address by hand: use the next number
        doc = {
            "name": f"{body.first_name} {body.last_name}",
            "first_name": body.first_name,
            "last_name": body.last_name,
            "email": email,
            "password_hash": "",  # never matches, so a demo user can't be signed in to with a password
            "is_demo": True,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        try:
            res = await db.users.insert_one(doc)
        except DuplicateKeyError:
            continue
        doc["_id"] = res.inserted_id
        return {"token": create_token(str(res.inserted_id)), "user": public_user(doc)}


@router.get("/me")
async def me(user: dict = Depends(current_user)):
    return public_user(user)
