"""Central settings, read from environment variables / .env."""
import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parents[2]  # project root (ai-interviewer/)
# Prefer the documented project-root .env.  Also support backend/.env so a
# local setup started from backend/ does not silently lose its provider keys.
ENV_FILE = BASE_DIR / ".env"
if not ENV_FILE.exists():
    ENV_FILE = BASE_DIR / "backend" / ".env"
load_dotenv(ENV_FILE)


class Settings:
    # --- Core ---
    APP_NAME: str = "AI Interviewer"
    JWT_SECRET: str = os.getenv("JWT_SECRET", "change-me-in-production")
    JWT_EXPIRE_MINUTES: int = int(os.getenv("JWT_EXPIRE_MINUTES", "1440"))

    # --- MongoDB ---
    # Use "mongomock://" for an in-memory database while developing without MongoDB.
    MONGODB_URI: str = os.getenv("MONGODB_URI", "mongodb://localhost:27017")
    MONGODB_DB: str = os.getenv("MONGODB_DB", "ai_interviewer")

    # --- Groq LLM ---
    GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "")
    # llama-3.3-70b-versatile was retired for Groq developer/free accounts in
    # August 2026. GPT-OSS 120B supports JSON mode and is its recommended
    # replacement for this workload.
    GROQ_MODEL: str = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
    STT_MODEL: str = os.getenv("STT_MODEL", "whisper-large-v3-turbo")

    # --- Beyond Presence (video avatar) ---
    BEY_API_KEY: str = os.getenv("BEY_API_KEY", "")
    BEY_AVATAR_ID: str = os.getenv("BEY_AVATAR_ID", "b9be11b8-89fb-4227-8f86-4a881393cbdb")
    # Optional: id of an OpenAI-compatible LLM API you registered in the Beyond Presence
    # dashboard (e.g. Groq). Leave empty to use Beyond Presence's default LLM.
    BEY_LLM_API_ID: str = os.getenv("BEY_LLM_API_ID", "")
    BEY_LLM_MODEL: str = os.getenv("BEY_LLM_MODEL", "openai/gpt-oss-120b")
    BEY_API_BASE: str = os.getenv("BEY_API_BASE", "https://api.bey.dev")

    # --- Interview ---
    MAX_RESUME_MB: int = int(os.getenv("MAX_RESUME_MB", "5"))
    NUM_QUESTIONS: int = int(os.getenv("NUM_QUESTIONS", "6"))
    MAX_FOLLOWUPS: int = int(os.getenv("MAX_FOLLOWUPS", "1"))

    CORS_ORIGINS: list[str] = [o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",")]

    @property
    def llm_enabled(self) -> bool:
        return bool(self.GROQ_API_KEY)

    @property
    def bey_enabled(self) -> bool:
        return bool(self.BEY_API_KEY)


settings = Settings()
