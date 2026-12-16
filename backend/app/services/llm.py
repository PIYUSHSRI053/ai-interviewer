"""Groq LLM client returning JSON. Returns None when no key is set or the call fails,
so callers can fall back to the rule-based offline mode."""
import json
import logging

from ..config import settings

log = logging.getLogger("llm")
_client = None


def _get_client():
    global _client
    if _client is None and settings.llm_enabled:
        from groq import AsyncGroq
        _client = AsyncGroq(api_key=settings.GROQ_API_KEY)
    return _client


async def chat_json(system: str, user: str, temperature: float = 0.4, max_tokens: int = 1500) -> dict | None:
    client = _get_client()
    if client is None:
        return None
    try:
        resp = await client.chat.completions.create(
            model=settings.GROQ_MODEL,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
            temperature=temperature,
            max_tokens=max_tokens,
            response_format={"type": "json_object"},
        )
        return json.loads(resp.choices[0].message.content)
    except Exception as exc:  # network, rate limit, bad JSON
        log.warning("Groq call failed, using offline fallback: %s", exc)
        return None
