"""Beyond Presence integration (managed agents).

Flow: create a managed agent whose system prompt holds the RAG-built question plan ->
the candidate talks to the avatar in an embedded room at https://bey.chat/<agent_id> ->
on finish we fetch the call transcript and score it like any other interview.
Docs: https://docs.bey.dev
"""
import httpx

from ..config import settings


class BeyondPresenceError(RuntimeError):
    pass


def _headers():
    return {"x-api-key": settings.BEY_API_KEY, "Content-Type": "application/json"}


async def create_agent(name: str, system_prompt: str, greeting: str) -> dict:
    body = {
        "name": name[:100],
        "avatar_id": settings.BEY_AVATAR_ID,
        "system_prompt": system_prompt[:10000],
        "greeting": greeting[:1000],
        "language": "en",
        "max_session_length_minutes": 30,
    }
    if settings.BEY_LLM_API_ID:  # route the avatar's brain through Groq (OpenAI-compatible)
        body["llm"] = {
            "type": "openai_compatible",
            "api_id": settings.BEY_LLM_API_ID,
            "model": settings.BEY_LLM_MODEL,
            "temperature": 0.5,
        }
    async with httpx.AsyncClient(base_url=settings.BEY_API_BASE, timeout=30) as c:
        r = await c.post("/v1/agents", headers=_headers(), json=body)
    if r.status_code >= 300:
        raise BeyondPresenceError(f"Beyond Presence agent creation failed ({r.status_code}): {r.text[:300]}")
    agent = r.json()
    return {"agent_id": agent["id"], "room_url": f"https://bey.chat/{agent['id']}"}


async def fetch_transcript(agent_id: str) -> list[dict]:
    """Return [{sender: 'ai'|'user', message, sent_at}] for the latest call with this agent."""
    async with httpx.AsyncClient(base_url=settings.BEY_API_BASE, timeout=30) as c:
        calls, cursor = [], None
        for _ in range(5):  # walk a few pages of recent calls
            params = {"limit": 50}
            if cursor:
                params["cursor"] = cursor
            r = await c.get("/v1/calls", headers=_headers(), params=params)
            if r.status_code >= 300:
                raise BeyondPresenceError(f"Could not list calls ({r.status_code})")
            page = r.json()
            items = page if isinstance(page, list) else page.get("data", [])
            calls += [x for x in items if x.get("agent_id") == agent_id]
            cursor = None if isinstance(page, list) else page.get("next_cursor")
            if calls or not cursor:
                break
        if not calls:
            return []
        call = sorted(calls, key=lambda x: x.get("started_at") or "")[-1]
        r = await c.get(f"/v1/calls/{call['id']}/messages", headers=_headers())
        if r.status_code >= 300:
            raise BeyondPresenceError(f"Could not fetch transcript ({r.status_code})")
        return r.json()


async def delete_agent(agent_id: str) -> None:
    async with httpx.AsyncClient(base_url=settings.BEY_API_BASE, timeout=15) as c:
        await c.delete(f"/v1/agents/{agent_id}", headers=_headers())


def transcript_to_turns(messages: list[dict]) -> list[dict]:
    """Pair each AI turn with the candidate's reply that follows it."""
    turns, current = [], None
    for m in messages:
        if m.get("sender") == "ai":
            if current and current["answer"]:
                turns.append(current)
                current = None
            if current is None:
                current = {"question": m.get("message", ""), "answer": "", "type": "avatar"}
            else:
                current["question"] += " " + m.get("message", "")
        elif m.get("sender") == "user" and current is not None:
            current["answer"] = (current["answer"] + " " + m.get("message", "")).strip()
    if current and current["answer"]:
        turns.append(current)
    return turns
