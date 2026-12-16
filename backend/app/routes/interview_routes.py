from datetime import datetime, timezone

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from ..auth import current_user
from ..config import settings
from ..db import get_db
from ..services import beyond, interviewer, sentiment
from ..services.rag import ResumeIndex
from ..services.resume import ResumeError, chunk_text, extract_text

router = APIRouter(prefix="/api/interviews", tags=["interviews"])


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


INTEGRITY_LIMIT = 5
INTEGRITY_TYPES = {
    "no_face": "Face not visible",
    "multiple_faces": "More than one person in view",
    "looking_away": "Looking away from the screen",
    "device_seen": "Phone or other device in view",
    "tab_switch": "Left the interview tab",
    "window_blur": "Switched to another window",
    "paste": "Pasted text into an answer",
    "fullscreen_exit": "Exited full screen",
    "camera_off": "Camera turned off or blocked",
}


def integrity_of(doc: dict) -> dict:
    integ = doc.get("integrity") or {}
    events = integ.get("events", [])
    return {
        "warnings": len(events),
        "limit": INTEGRITY_LIMIT,
        "flagged": bool(integ.get("flagged")),
        "status": "flagged" if integ.get("flagged") else ("warnings" if events else "clean"),
        "events": events,
    }


def serialize(doc: dict, full: bool = True) -> dict:
    answered = [t for t in doc.get("turns", []) if t.get("answer")]
    started = doc.get("started_at")
    ended = doc.get("completed_at")
    duration = None
    if started and ended:
        duration = round((datetime.fromisoformat(ended) - datetime.fromisoformat(started)).total_seconds() / 60, 1)
    integ = integrity_of(doc)
    report = doc.get("report") or {}
    out = {
        "id": str(doc["_id"]),
        "candidate_name": doc["candidate_name"],
        "role": doc["role"],
        "mode": doc["mode"],
        "video_provider": doc.get("video_provider"),
        "status": doc["status"],
        "created_at": doc["created_at"],
        "completed_at": doc.get("completed_at"),
        "started_at": doc.get("started_at"),
        "resume_filename": doc["resume"]["filename"],
        "overall": report.get("overall"),
        "band": report.get("band"),
        "answered": len({t["qid"] for t in answered}) if doc.get("video_provider") != "beyond" else len(answered),
        "total_questions": len(doc.get("questions", [])),
        "duration_minutes": duration,
        "integrity_status": integ["status"],
        "integrity_warnings": integ["warnings"],
        "dimensions": [{"key": d["key"], "name": d["name"], "score": d["score"]} for d in report.get("dimensions", [])],
        "strengths": report.get("strengths", []),
        "concerns": report.get("concerns", []),
    }
    if full:
        out.update(
            profile={k: v for k, v in (doc.get("profile") or {}).items() if k not in ("probe_points", "gaps")},
            turns=[{k: v for k, v in t.items() if k != "eval"}
                   | {"note": (t.get("eval") or {}).get("note"), "answer_score": (t.get("eval") or {}).get("quick_score")}
                   for t in doc.get("turns", [])],
            integrity=integ,
            report=doc.get("report"),
            bey=doc.get("bey"),
        )
    return out


async def load(interview_id: str, user: dict) -> dict:
    try:
        oid = ObjectId(interview_id)
    except InvalidId:
        raise HTTPException(404, "Interview not found")
    doc = await get_db().interviews.find_one({"_id": oid, "user_id": str(user["_id"])})
    if not doc:
        raise HTTPException(404, "Interview not found")
    return doc


def make_turn(q: dict, is_followup: bool = False, text: str | None = None) -> dict:
    return {
        "qid": q["id"], "question": text or q["text"], "type": q.get("type"), "focus": q.get("focus"),
        "is_followup": is_followup, "answer": None, "sentiment": None, "asked_at": now(),
    }


@router.post("")
async def create_interview(
    candidate_name: str = Form(..., min_length=2, max_length=80),
    role: str = Form(..., min_length=2, max_length=120),
    resume: UploadFile = File(...),
    user: dict = Depends(current_user),
):
    """Steps 1-4 of the flow: name, role, resume upload, AI reads the resume (RAG)."""
    if not (resume.filename or "").lower().endswith(".pdf"):
        raise HTTPException(400, "Please upload your resume as a PDF.")
    data = await resume.read()
    if len(data) > settings.MAX_RESUME_MB * 1024 * 1024:
        raise HTTPException(400, f"Resume must be under {settings.MAX_RESUME_MB} MB.")
    try:
        text = extract_text(data)
    except ResumeError as e:
        raise HTTPException(400, str(e))

    chunks = chunk_text(text)
    index = ResumeIndex(chunks)
    profile = await interviewer.analyze_resume(role, index, text)
    questions = await interviewer.plan_questions(role, profile, index, settings.NUM_QUESTIONS)

    doc = {
        "user_id": str(user["_id"]),
        "candidate_name": candidate_name.strip(),
        "role": role.strip(),
        "mode": None,
        "video_provider": None,
        "resume": {"filename": resume.filename, "text": text, "chunks": chunks},
        "profile": profile,
        "questions": questions,
        "turns": [],
        "status": "ready",
        "created_at": now(),
        "llm": settings.llm_enabled,
    }
    res = await get_db().interviews.insert_one(doc)
    doc["_id"] = res.inserted_id
    return serialize(doc) | {"video_available": "beyond" if settings.bey_enabled else "browser"}


class StartIn(BaseModel):
    mode: str = Field(pattern="^(text|video)$")


@router.post("/{interview_id}/start")
async def start(interview_id: str, body: StartIn, user: dict = Depends(current_user)):
    """Step 5: the candidate picks video or text."""
    doc = await load(interview_id, user)
    if doc["status"] != "ready":
        return serialize(doc)
    update = {"mode": body.mode, "status": "in_progress", "turns": [make_turn(doc["questions"][0])],
              "started_at": now(), "integrity": {"events": [], "flagged": False}}
    if body.mode == "video":
        update["video_provider"] = "browser"
        if settings.bey_enabled:
            try:
                name = doc["candidate_name"]
                update["bey"] = await beyond.create_agent(
                    f"Interview {name} - {doc['role']}",
                    interviewer.avatar_system_prompt(name, doc["role"], doc["profile"], doc["questions"]),
                    f"Hi {name.split()[0]}, I'm Ava. Thanks for joining. This interview for the "
                    f"{doc['role']} role takes about 15 minutes. Ready to begin?",
                )
                update["video_provider"] = "beyond"
                update["turns"] = []
            except beyond.BeyondPresenceError as e:
                update["bey_error"] = str(e)  # fall back to in-browser video interview
    await get_db().interviews.update_one({"_id": doc["_id"]}, {"$set": update})
    doc.update(update)
    return serialize(doc)


class AnswerIn(BaseModel):
    answer: str = Field(min_length=1, max_length=8000)


@router.post("/{interview_id}/answer")
async def answer(interview_id: str, body: AnswerIn, user: dict = Depends(current_user)):
    doc = await load(interview_id, user)
    if doc["status"] != "in_progress":
        raise HTTPException(400, "This interview is already finished.")
    turns = doc["turns"]
    if not turns or turns[-1]["answer"] is not None:
        raise HTTPException(400, "No open question to answer.")

    turn = turns[-1]
    turn["answer"] = body.answer.strip()
    turn["answered_at"] = now()
    turn["sentiment"] = sentiment.analyze(turn["answer"])

    index = ResumeIndex(doc["resume"]["chunks"])
    q = next(x for x in doc["questions"] if x["id"] == turn["qid"])
    followups_used = sum(1 for t in turns if t["qid"] == q["id"] and t["is_followup"])
    asked = len({t["qid"] for t in turns})
    planned_next = doc["questions"][asked] if asked < len(doc["questions"]) else None
    ev = await interviewer.evaluate_answer(
        doc["role"], {**q, "text": turn["question"],
                      "next_topic": (planned_next or {}).get("text", "")}, turn["answer"], index,
        can_follow_up=followups_used < settings.MAX_FOLLOWUPS,
    )
    turn["eval"] = ev

    next_turn = None
    if ev.get("needs_followup") and ev.get("followup"):
        next_turn = make_turn(q, is_followup=True, text=ev["followup"])
    else:
        if planned_next:
            # Groq rewrites the next planned topic with context from the answer.
            # The plan still controls coverage and the number of questions.
            adaptive_text = str(ev.get("next_question") or "").strip()
            next_turn = make_turn(planned_next, text=adaptive_text or None)
    if next_turn:
        turns.append(next_turn)

    await get_db().interviews.update_one({"_id": doc["_id"]}, {"$set": {"turns": turns}})
    return {
        "sentiment": turn["sentiment"],
        "next": next_turn,
        "done": next_turn is None,
        "progress": {"asked": len({t["qid"] for t in turns}), "total": len(doc["questions"])},
    }


async def complete(doc: dict, flagged: bool = False) -> dict:
    turns = doc["turns"]
    if doc.get("video_provider") == "beyond":
        try:
            messages = await beyond.fetch_transcript(doc["bey"]["agent_id"])
            turns = beyond.transcript_to_turns(messages) or turns
        except beyond.BeyondPresenceError as e:
            if not flagged:
                raise HTTPException(502, "Could not fetch the video conversation yet. Please try Finish again in a moment.")
        for t in turns:
            if t.get("answer") and not t.get("sentiment"):
                t["sentiment"] = sentiment.analyze(t["answer"])

    answered = [t for t in turns if t.get("answer")]
    if not answered and not flagged:
        raise HTTPException(400, "Answer at least one question before finishing.")

    # per-answer assessment for answers that don't have one yet (e.g. video transcripts)
    index = ResumeIndex(doc["resume"]["chunks"])
    for t in answered:
        if not t.get("eval"):
            t["eval"] = await interviewer.evaluate_answer(doc["role"], {"text": t["question"]}, t["answer"], index, False)

    sent = sentiment.summarize([t["sentiment"] for t in answered if t.get("sentiment")])
    if answered:
        report = await interviewer.score_interview(doc["role"], doc["profile"], answered, sent)
    else:
        report = {"overall": 0, "band": "Fail", "dimensions": [], "strengths": [], "concerns": [],
                  "next_round_questions": [], "summary": "", "sentiment": sent}

    integ = integrity_of(doc)
    report["integrity"] = {k: integ[k] for k in ("warnings", "limit", "status", "events")}
    if flagged or integ["flagged"]:
        report["content_score"] = report["overall"]
        report["band"] = "Fail"
        report["cheating_detected"] = True
        kinds = sorted({e["label"] for e in integ["events"]})
        report["concerns"] = [f"Cheating suspected: {integ['warnings']} integrity warnings ({', '.join(kinds)})."] + report["concerns"][:2]
        report["summary"] = (f"Interview stopped and marked FAIL after {integ['warnings']} integrity warnings, "
                             f"indicating likely cheating. " + (report.get("summary") or ""))
    else:
        report["cheating_detected"] = False
        if integ["warnings"]:
            report["concerns"] = report["concerns"][:2] + [f"{integ['warnings']} integrity warning(s) during the interview; review before deciding."]

    update = {"turns": turns, "report": report, "status": "completed", "completed_at": now()}
    await get_db().interviews.update_one({"_id": doc["_id"]}, {"$set": update})
    doc.update(update)
    if doc.get("video_provider") == "beyond":
        try:
            await beyond.delete_agent(doc["bey"]["agent_id"])
        except Exception:
            pass
    return serialize(doc)


@router.post("/{interview_id}/finish")
async def finish(interview_id: str, user: dict = Depends(current_user)):
    doc = await load(interview_id, user)
    if doc["status"] == "completed":
        return serialize(doc)
    return await complete(doc)


class IntegrityIn(BaseModel):
    type: str = Field(max_length=40)
    detail: str = Field(default="", max_length=300)


@router.post("/{interview_id}/integrity")
async def integrity_event(interview_id: str, body: IntegrityIn, user: dict = Depends(current_user)):
    """Log one suspected-cheating event. Nothing is recorded except this text log.
    At INTEGRITY_LIMIT warnings the interview is stopped and marked Fail."""
    doc = await load(interview_id, user)
    if body.type not in INTEGRITY_TYPES:
        raise HTTPException(400, "Unknown event type")
    if doc["status"] != "in_progress":
        return {"warnings": integrity_of(doc)["warnings"], "limit": INTEGRITY_LIMIT, "flagged": integrity_of(doc)["flagged"], "ended": True}
    integ = doc.get("integrity") or {"events": [], "flagged": False}
    integ["events"].append({
        "type": body.type, "label": INTEGRITY_TYPES[body.type], "detail": body.detail,
        "at": now(), "question": len({t["qid"] for t in doc.get("turns", [])}),
    })
    integ["flagged"] = len(integ["events"]) >= INTEGRITY_LIMIT
    await get_db().interviews.update_one({"_id": doc["_id"]}, {"$set": {"integrity": integ}})
    doc["integrity"] = integ
    ended = False
    if integ["flagged"]:
        await complete(doc, flagged=True)
        ended = True
    return {"warnings": len(integ["events"]), "limit": INTEGRITY_LIMIT, "flagged": integ["flagged"], "ended": ended,
            "label": INTEGRITY_TYPES[body.type]}


@router.get("")
async def history(user: dict = Depends(current_user)):
    cur = get_db().interviews.find({"user_id": str(user["_id"])}).sort("created_at", -1).limit(100)
    return [serialize(d, full=False) async for d in cur]


@router.get("/stats/summary")
async def stats(user: dict = Depends(current_user)):
    docs = [d async for d in get_db().interviews.find({"user_id": str(user["_id"])})]
    done = [d for d in docs if d.get("report")]
    scores = [d["report"]["overall"] for d in done]
    return {
        "total": len(docs),
        "completed": len(done),
        "average": round(sum(scores) / len(scores)) if scores else None,
        "best": max(scores) if scores else None,
        "flagged": sum(1 for d in done if d["report"].get("cheating_detected")),
    }


@router.get("/{interview_id}")
async def get_one(interview_id: str, user: dict = Depends(current_user)):
    return serialize(await load(interview_id, user))


@router.delete("/{interview_id}")
async def delete(interview_id: str, user: dict = Depends(current_user)):
    doc = await load(interview_id, user)
    await get_db().interviews.delete_one({"_id": doc["_id"]})
    return {"deleted": True}
