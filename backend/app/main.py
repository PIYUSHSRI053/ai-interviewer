"""AI Interviewer API + static website.

Run:  uvicorn app.main:app --reload --port 8000   (from the backend/ folder)
Then open http://localhost:8000
"""
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .auth import current_user
from .config import BASE_DIR, settings
from .db import init_indexes
from .routes import auth_routes, interview_routes


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_indexes()
    yield


app = FastAPI(title=settings.APP_NAME, lifespan=lifespan)
app.add_middleware(
    CORSMiddleware, allow_origins=settings.CORS_ORIGINS, allow_credentials=False,
    allow_methods=["*"], allow_headers=["*"],
)
app.include_router(auth_routes.router)
app.include_router(interview_routes.router)


@app.get("/api/health")
async def health():
    return {
        "ok": True,
        "llm": "groq" if settings.llm_enabled else "offline-fallback",
        "model": settings.GROQ_MODEL if settings.llm_enabled else None,
        "video": "beyond-presence" if settings.bey_enabled else "browser",
        "transcribe": settings.llm_enabled,
        "database": "mongomock" if settings.MONGODB_URI.startswith("mongomock") else "mongodb",
    }


@app.post("/api/transcribe")
async def transcribe(audio: UploadFile = File(...), user: dict = Depends(current_user)):
    """Speech-to-text for mic answers. Audio is transcribed in memory and never stored."""
    if not settings.llm_enabled:
        raise HTTPException(503, "Voice transcription is not available. Please type your answer.")
    data = await audio.read()
    if len(data) > 20 * 1024 * 1024:
        raise HTTPException(400, "Recording is too long. Please keep answers under a few minutes.")
    from groq import AsyncGroq
    client = AsyncGroq(api_key=settings.GROQ_API_KEY)
    try:
        res = await client.audio.transcriptions.create(
            file=(audio.filename or "answer.webm", data), model=settings.STT_MODEL, language="en",
        )
    except Exception:
        raise HTTPException(502, "Could not transcribe the recording. Please try again or type your answer.")
    return {"text": (res.text or "").strip()}


# Serve the website (HTML/CSS/JS) from /frontend
app.mount("/", StaticFiles(directory=BASE_DIR / "frontend", html=True), name="site")
