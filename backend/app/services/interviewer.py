"""Interview brain: resume understanding (RAG + LLM), question planning, adaptive
follow-ups and final scoring. Every step has an offline fallback so the app still
works without a Groq key."""
import re

from . import llm
from .rag import ResumeIndex

DIMENSIONS = [
    {"key": "skills", "name": "Role-relevant skills", "weight": 0.30},
    {"key": "experience", "name": "Experience match", "weight": 0.20},
    {"key": "problem_solving", "name": "Problem solving", "weight": 0.20},
    {"key": "communication", "name": "Communication", "weight": 0.15},
    {"key": "behavioural", "name": "Behavioural fit", "weight": 0.15},
]

COMMON_SKILLS = [
    "python", "java", "javascript", "typescript", "react", "node", "sql", "mongodb", "aws", "azure",
    "gcp", "docker", "kubernetes", "machine learning", "deep learning", "nlp", "pytorch", "tensorflow",
    "fastapi", "django", "flask", "html", "css", "git", "rest", "graphql", "excel", "tableau",
    "power bi", "figma", "c++", "go", "rust", "linux", "spark", "pandas", "data analysis",
    "communication", "leadership", "project management", "agile", "scrum", "marketing", "sales",
]


def band_for(score: float) -> str:
    if score >= 80:
        return "Strong yes"
    if score >= 65:
        return "Yes"
    if score >= 50:
        return "Maybe"
    return "No"


# ---------------------------------------------------------------- resume analysis
async def analyze_resume(role: str, index: ResumeIndex, full_text: str) -> dict:
    ctx = index.profile_context()
    role_ctx = index.context(role, k=3)
    sections = "\n\n".join(f"[{k.upper()}]\n{v}" for k, v in ctx.items() if v)
    data = await llm.chat_json(
        "You are an expert technical recruiter. Read retrieved resume excerpts and return JSON only.",
        f"""Target role: {role}

Resume excerpts retrieved by topic:
{sections}

Excerpts most related to the role:
{role_ctx}

Return JSON with keys:
"summary" (2 sentences), "experience_years" (number, best estimate),
"skills" (list of up to 12 strings), "highlights" (list of 3 strengths for this role),
"gaps" (list of up to 3 gaps vs the role), "probe_points" (list of 3 specific resume claims worth verifying).""",
    )
    if data:
        data.setdefault("skills", [])
        return data
    return _fallback_profile(role, full_text)


def _fallback_profile(role: str, text: str) -> dict:
    lower = text.lower()
    skills = [s for s in COMMON_SKILLS if re.search(r"\b" + re.escape(s) + r"\b", lower)][:12]
    years = re.findall(r"(\d{1,2})\+?\s*(?:years|yrs)", lower)
    exp = max([int(y) for y in years], default=0)
    first_lines = [l.strip() for l in text.split("\n") if len(l.strip()) > 30][:2]
    return {
        "summary": " ".join(first_lines)[:280] or f"Candidate applying for {role}.",
        "experience_years": exp,
        "skills": skills,
        "highlights": [f"Experience with {s}" for s in skills[:3]] or ["Resume received"],
        "gaps": [],
        "probe_points": [f"Depth of hands-on work with {s}" for s in skills[:3]],
    }


# ---------------------------------------------------------------- question plan
async def plan_questions(role: str, profile: dict, index: ResumeIndex, n: int) -> list[dict]:
    probe_ctx = "\n---\n".join(index.context(p, k=1) for p in profile.get("probe_points", [])[:3])
    data = await llm.chat_json(
        "You are a senior interviewer designing a first-round screening interview. Return JSON only.",
        f"""Role: {role}
Candidate profile: {profile}
Resume evidence for probe points:
{probe_ctx}

Write exactly {n} interview questions, mixing types:
~30% "resume" (deep-dive into a specific project or claim, cite it), ~40% "competency" (core skills for the role),
~30% "behavioural" (ownership, teamwork, conflict, learning).
Order: start warm (an intro question), end with a behavioural one. Each question is one or two sentences, spoken naturally.
Return JSON: {{"questions": [{{"type": "...", "text": "...", "focus": "what it tests (3-6 words)"}}]}}""",
        temperature=0.6,
    )
    qs = (data or {}).get("questions") or []
    qs = [q for q in qs if isinstance(q, dict) and q.get("text")][:n]
    if len(qs) < n:
        qs += _fallback_questions(role, profile)[len(qs):n]
    for i, q in enumerate(qs):
        q["id"] = f"q{i + 1}"
        q.setdefault("type", "competency")
        q.setdefault("focus", "")
    return qs


def _fallback_questions(role: str, profile: dict) -> list[dict]:
    skills = profile.get("skills") or ["your main tools"]
    s1, s2 = skills[0], skills[1] if len(skills) > 1 else skills[0]
    return [
        {"type": "resume", "text": f"Walk me through your background and what draws you to the {role} role.", "focus": "motivation and background"},
        {"type": "resume", "text": f"Your resume mentions {s1}. Tell me about a project where you used it and what you personally built.", "focus": "depth of hands-on work"},
        {"type": "competency", "text": f"What are the most important skills for a {role}, and how have you shown them?", "focus": "role understanding"},
        {"type": "competency", "text": f"Describe a hard technical or work problem involving {s2}. How did you break it down?", "focus": "problem solving"},
        {"type": "competency", "text": "How do you check the quality of your own work before you hand it over?", "focus": "quality and rigour"},
        {"type": "behavioural", "text": "Tell me about a time you disagreed with a teammate. What happened and what did you learn?", "focus": "collaboration and conflict"},
        {"type": "behavioural", "text": "Describe something you taught yourself recently. How did you go about it?", "focus": "learning ability"},
        {"type": "behavioural", "text": "Tell me about a time something you owned went wrong. What did you do?", "focus": "ownership"},
    ]


# ---------------------------------------------------------------- follow-ups
async def evaluate_answer(role: str, question: dict, answer: str, index: ResumeIndex, can_follow_up: bool) -> dict:
    evidence = index.context(question["text"] + " " + answer, k=2)
    data = await llm.chat_json(
        "You are an interviewer deciding whether to ask a follow-up. Return JSON only.",
        f"""Role: {role}
Question: {question['text']}
Candidate answer: {answer}
Related resume evidence: {evidence}

The next planned topic is: {question.get('next_topic', '')}

Return JSON: {{"quick_score": 1-5, "note": "one short sentence on answer quality",
"needs_followup": true/false (true only if the answer is vague, very short, or contradicts the resume),
"followup": "one natural follow-up question, or empty string",
"next_question": "Rewrite the next planned question so it naturally builds on this answer, or empty string if there is no next topic"}}""",
        temperature=0.3,
        max_tokens=300,
    )
    if not data:
        words = len(answer.split())
        data = {
            "quick_score": 2 if words < 25 else 3 if words < 70 else 4,
            "note": "Short answer." if words < 25 else "Reasonably detailed answer.",
            "needs_followup": words < 25,
            "followup": "Could you give a concrete example, including what you did and the result?",
            "next_question": "",
        }
    if not can_follow_up:
        data["needs_followup"] = False
    return data


# ---------------------------------------------------------------- scoring
async def score_interview(role: str, profile: dict, turns: list[dict], sentiment_summary: dict) -> dict:
    transcript = "\n\n".join(
        f"Q{i + 1} [{t.get('type', '')}]: {t['question']}\nA: {t.get('answer') or '(no answer)'}"
        for i, t in enumerate(turns)
    )
    dims = ", ".join(f'"{d["key"]}" ({d["name"]})' for d in DIMENSIONS)
    data = await llm.chat_json(
        "You are a fair, evidence-based hiring assessor. Ignore name, gender, age, accent and tone; "
        "judge only the content of answers. Return JSON only.",
        f"""Role: {role}
Resume profile: {profile}

Interview transcript:
{transcript}

Score each dimension 1-5 with one short quoted piece of evidence from the transcript.
Dimensions: {dims}
Return JSON: {{"dimensions": {{"<key>": {{"score": 1-5, "evidence": "..."}}}},
"strengths": [3 strings], "concerns": [up to 3 strings], "next_round_questions": [3 strings],
"summary": "3 sentence assessment"}}""",
        temperature=0.2,
        max_tokens=1800,
    )
    if not data:
        data = _fallback_score(turns, profile)

    dims_out = []
    total = 0.0
    raw = data.get("dimensions") or {}
    for d in DIMENSIONS:
        item = raw.get(d["key"]) or {}
        try:
            s = max(1, min(5, int(round(float(item.get("score", 3))))))
        except (TypeError, ValueError):
            s = 3
        total += (s / 5) * d["weight"] * 100
        dims_out.append({**d, "score": s, "evidence": item.get("evidence", "")})
    overall = round(total)
    return {
        "overall": overall,
        "band": band_for(overall),
        "dimensions": dims_out,
        "strengths": data.get("strengths", [])[:3],
        "concerns": data.get("concerns", [])[:3],
        "next_round_questions": data.get("next_round_questions", [])[:3],
        "summary": data.get("summary", ""),
        "sentiment": sentiment_summary,
    }


def _fallback_score(turns: list[dict], profile: dict) -> dict:
    answered = [t for t in turns if t.get("answer")]
    lengths = [len(t["answer"].split()) for t in answered] or [0]
    avg = sum(lengths) / len(lengths)
    base = 2 if avg < 25 else 3 if avg < 60 else 4
    coverage = len(answered) / max(len(turns), 1)
    skills_hit = sum(
        1 for s in profile.get("skills", []) for t in answered if s.lower() in t["answer"].lower()
    )
    def ev(kind):
        t = next((t for t in answered if t.get("type") == kind), answered[0] if answered else None)
        return (t["answer"][:120] + "…") if t else ""
    return {
        "dimensions": {
            "skills": {"score": min(5, base + (1 if skills_hit >= 2 else 0)), "evidence": ev("competency")},
            "experience": {"score": base, "evidence": ev("resume")},
            "problem_solving": {"score": base, "evidence": ev("competency")},
            "communication": {"score": min(5, base + (1 if 40 <= avg <= 180 else 0)), "evidence": ev("resume")},
            "behavioural": {"score": base if coverage > 0.8 else max(1, base - 1), "evidence": ev("behavioural")},
        },
        "strengths": [f"Discussed hands-on work with {s}" for s in profile.get("skills", [])
                      if any(s.lower() in t["answer"].lower() for t in answered)][:3] or ["Completed the interview"],
        "concerns": ["Answers were brief; ask for concrete examples next round."] if avg < 40 else [],
        "next_round_questions": [
            "Walk through the architecture of your most complex project.",
            "What trade-offs did you make, and what would you change now?",
            "How do you measure the impact of your work?",
        ],
        "summary": "Assessment based on answer depth, coverage of the planned questions and how well answers "
                   "connect to the skills in the resume.",
    }


# ---------------------------------------------------------------- avatar prompt
def avatar_system_prompt(name: str, role: str, profile: dict, questions: list[dict]) -> str:
    qs = "\n".join(f"{i + 1}. {q['text']}" for i, q in enumerate(questions))
    return f"""You are Ava, a friendly, professional AI interviewer running a first-round screening
interview for the role of {role}. The candidate is {name}.

Candidate resume summary: {profile.get('summary', '')}
Key skills: {', '.join(profile.get('skills', []))}

Ask these questions in order, one at a time. Wait for the full answer. If an answer is vague,
ask ONE short follow-up asking for a concrete example, then move on.
{qs}

Rules: keep your turns short (under 40 words). Never give the candidate answers or hints, even if asked. Do not give feedback or scores. Do not discuss
salary or hiring decisions. After the last question, thank the candidate and tell them to press
"Finish interview" to see their score card."""
