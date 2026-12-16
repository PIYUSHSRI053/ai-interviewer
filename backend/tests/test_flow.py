"""End-to-end test of the whole flow using an in-memory MongoDB and offline LLM.
Run from backend/:  MONGODB_URI=mongomock:// GROQ_API_KEY= BEY_API_KEY= python -m pytest -q
"""
import io
import os

os.environ["MONGODB_URI"] = "mongomock://"
os.environ["GROQ_API_KEY"] = ""
os.environ["BEY_API_KEY"] = ""

from fastapi.testclient import TestClient  # noqa: E402
from reportlab.lib.pagesizes import A4  # noqa: E402
from reportlab.pdfgen import canvas  # noqa: E402

from app.main import app  # noqa: E402

RESUME = """Priya Sharma - Backend Engineer
Experience: 4 years building APIs with Python, FastAPI and MongoDB at Acme Payments.
Led migration of a monolith to Docker and Kubernetes on AWS, cutting deploy time by 60%.
Built a fraud detection service using machine learning and pandas.
Skills: Python, FastAPI, Django, SQL, MongoDB, Docker, Kubernetes, AWS, Git, REST
Education: B.Tech Computer Science, IIT Delhi, 2020
Projects: Real-time chat app with React and Node; open-source contributor to an NLP library."""


def make_pdf(text: str) -> bytes:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    y = 800
    for line in text.split("\n"):
        c.drawString(40, y, line)
        y -= 18
    c.save()
    return buf.getvalue()


def test_full_flow():
    with TestClient(app) as client:
        r = client.post("/api/auth/register", json={"name": "Priya", "email": "priya@example.com", "password": "secret123"})
        assert r.status_code == 200, r.text
        token = r.json()["token"]
        h = {"Authorization": f"Bearer {token}"}

        assert client.post("/api/auth/register", json={"name": "P", "email": "priya@example.com", "password": "secret123"}).status_code in (409, 422)
        assert client.post("/api/auth/login", json={"email": "priya@example.com", "password": "wrongpass"}).status_code == 401
        assert client.post("/api/auth/login", json={"email": "priya@example.com", "password": "secret123"}).status_code == 200
        assert client.get("/api/auth/me", headers=h).json()["email"] == "priya@example.com"
        assert client.get("/api/interviews").status_code == 401

        r = client.post("/api/interviews", headers=h,
                        data={"candidate_name": "Priya Sharma", "role": "Backend Engineer"},
                        files={"resume": ("resume.pdf", make_pdf(RESUME), "application/pdf")})
        assert r.status_code == 200, r.text
        iv = r.json()
        assert iv["status"] == "ready" and iv["turns"] == []
        iv = client.post(f"/api/interviews/{iv['id']}/start", headers=h, json={"mode": "text"}).json()
        assert "python" in iv["profile"]["skills"]
        assert iv["turns"][0]["question"]

        # short answer -> follow-up, long answers -> move on
        r = client.post(f"/api/interviews/{iv['id']}/answer", headers=h, json={"answer": "I like backend work."})
        body = r.json()
        assert body["next"]["is_followup"] is True
        long_answer = ("At Acme Payments I built the fraud detection service in Python with FastAPI and MongoDB. "
                       "I designed the API, wrote the feature pipeline in pandas, and we reduced chargebacks by 18 percent. "
                       "I really enjoyed working with the team and I am proud of the result.")
        done = False
        steps = 0
        while not done and steps < 20:
            body = client.post(f"/api/interviews/{iv['id']}/answer", headers=h, json={"answer": long_answer}).json()
            assert body["sentiment"]["label"] == "positive"
            done = body["done"]
            steps += 1
        assert done

        rep = client.post(f"/api/interviews/{iv['id']}/finish", headers=h).json()
        assert rep["status"] == "completed"
        assert 0 <= rep["report"]["overall"] <= 100
        assert len(rep["report"]["dimensions"]) == 5
        assert rep["report"]["sentiment"]["label"] == "positive"

        hist = client.get("/api/interviews", headers=h).json()
        assert len(hist) == 1 and hist[0]["overall"] == rep["report"]["overall"]
        assert client.get("/api/interviews/stats/summary", headers=h).json()["completed"] == 1

        # bad uploads
        bad = client.post("/api/interviews", headers=h, data={"candidate_name": "X Y", "role": "Dev"},
                          files={"resume": ("r.txt", b"hello", "text/plain")})
        assert bad.status_code == 400

        # browser video mode (no Beyond Presence key)
        r = client.post("/api/interviews", headers=h,
                        data={"candidate_name": "Priya Sharma", "role": "Backend Engineer"},
                        files={"resume": ("resume.pdf", make_pdf(RESUME), "application/pdf")})
        v = client.post(f"/api/interviews/{r.json()['id']}/start", headers=h, json={"mode": "video"}).json()
        assert v["video_provider"] == "browser" and v["turns"][0]["question"]
        assert client.get("/").status_code == 200


def test_beyond_transcript_pairing():
    from app.services.beyond import transcript_to_turns
    msgs = [
        {"sender": "ai", "message": "Hi, ready?", "sent_at": "1"},
        {"sender": "user", "message": "Yes.", "sent_at": "2"},
        {"sender": "ai", "message": "Tell me about a project.", "sent_at": "3"},
        {"sender": "user", "message": "I built an API", "sent_at": "4"},
        {"sender": "user", "message": "in FastAPI.", "sent_at": "5"},
        {"sender": "ai", "message": "Thanks, that's all.", "sent_at": "6"},
    ]
    turns = transcript_to_turns(msgs)
    assert [t["answer"] for t in turns] == ["Yes.", "I built an API in FastAPI."]


def test_llm_scoring_path(monkeypatch):
    import asyncio
    from app.services import interviewer, llm

    async def fake(system, user, **kw):
        return {"dimensions": {"skills": {"score": 5, "evidence": "x"}, "experience": {"score": 4, "evidence": "y"},
                               "problem_solving": {"score": "4", "evidence": ""}, "communication": {"score": 3},
                               "behavioural": {"score": 9}},
                "strengths": ["a", "b", "c", "d"], "concerns": [], "next_round_questions": ["q"], "summary": "ok"}
    monkeypatch.setattr(llm, "chat_json", fake)
    rep = asyncio.run(interviewer.score_interview("Dev", {}, [{"question": "q", "answer": "a"}], {}))
    # 5*.3 + 4*.2 + 4*.2 + 3*.15 + 5*.15 = 4.3/5 -> 86
    assert rep["overall"] == 86 and rep["band"] == "Strong yes" and len(rep["strengths"]) == 3


def test_integrity_flag_fails_interview():
    with TestClient(app) as client:
        r = client.post("/api/auth/register", json={"name": "Ravi", "email": "ravi@example.com", "password": "secret123"})
        h = {"Authorization": f"Bearer {r.json()['token']}"}
        iv = client.post("/api/interviews", headers=h, data={"candidate_name": "Ravi K", "role": "Data Analyst"},
                         files={"resume": ("r.pdf", make_pdf(RESUME), "application/pdf")}).json()
        client.post(f"/api/interviews/{iv['id']}/start", headers=h, json={"mode": "text"})
        client.post(f"/api/interviews/{iv['id']}/answer", headers=h, json={"answer": "I built dashboards in SQL and Python for 3 years and reduced reporting time by 40 percent for the finance team."})
        assert client.post(f"/api/interviews/{iv['id']}/integrity", headers=h, json={"type": "bogus"}).status_code == 400
        kinds = ["tab_switch", "no_face", "device_seen", "paste"]
        for i, k in enumerate(kinds):
            res = client.post(f"/api/interviews/{iv['id']}/integrity", headers=h, json={"type": k}).json()
            assert res["warnings"] == i + 1 and not res["flagged"]
        res = client.post(f"/api/interviews/{iv['id']}/integrity", headers=h, json={"type": "looking_away"}).json()
        assert res["flagged"] and res["ended"]
        done = client.get(f"/api/interviews/{iv['id']}", headers=h).json()
        assert done["status"] == "completed" and done["band"] == "Fail"
        assert done["report"]["cheating_detected"] is True
        assert "Cheating suspected" in done["report"]["concerns"][0]
        assert done["integrity"]["warnings"] == 5 and done["integrity_status"] == "flagged"
        assert done["turns"][0]["answer_score"] is not None
        assert "probe_points" not in done["profile"]
        assert client.get("/api/interviews/stats/summary", headers=h).json()["flagged"] == 1
        # further answers are rejected
        assert client.post(f"/api/interviews/{iv['id']}/answer", headers=h, json={"answer": "x"}).status_code == 400


def test_demo_login():
    with TestClient(app) as client:
        def demo(first, last):
            return client.post("/api/auth/demo", json={"first_name": first, "last_name": last})

        a = demo(" Asha ", "Rao").json()
        n = int(a["user"]["email"].removeprefix("demoid").removesuffix("@demo.com"))
        assert a["user"]["name"] == "Asha Rao"
        me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {a['token']}"})
        assert me.json()["email"] == f"demoid{n}@demo.com"

        # a number already taken by a normal account is skipped
        client.post("/api/auth/register", json={"name": "Taken", "email": f"demoid{n + 1}@demo.com", "password": "secret123"})
        assert demo("Ben", "Li").json()["user"]["email"] == f"demoid{n + 2}@demo.com"

        assert demo("  ", "Rao").status_code == 422
        for pw in ("", "secret123"):
            assert client.post("/api/auth/login", json={"email": f"demoid{n}@demo.com", "password": pw}).status_code == 401
