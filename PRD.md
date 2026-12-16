# AI Interviewer PRD

Dec 16, 2026 · @Piyush Srivastava · Status: Draft

## Overview

AI Interviewer runs a first-round screening interview without a human. A candidate enters their name and target role, uploads a PDF resume, picks a video or text interview, and receives a score card at the end.

The AI reads the resume before the interview starts, so every question is tailored to the candidate's background and the role they applied for.

**Problem.** First-round screens take recruiters 20–45 minutes each, are hard to schedule across time zones, and vary in quality between interviewers. Candidates wait days for a slot and often get generic questions that ignore their resume.

**Solution.** An always-available interviewer that asks resume-aware questions, adapts follow-ups to answers, and scores every candidate against the same rubric.

## Goals and non-goals

**Goals (v1)**

1. A candidate goes from landing page to finished interview in under 30 minutes, with no scheduling.
2. Every question draws on the candidate's resume and the selected role.
3. Candidates choose the format that suits them: video or text.
4. Every interview ends in a structured score card a recruiter can act on in under 2 minutes.

**Non-goals (v1)**

- Making hire or reject decisions automatically. The score card informs a human; the only automatic outcome is Fail after 5 integrity warnings.
- Technical coding assessments or live code editors.
- Later interview rounds, panel interviews or offer management.
- Resume formats other than PDF.
- ATS integrations (planned for v2).

## Users

| User | What they need | How they use it |
| --- | --- | --- |
| Candidate | A fair, quick interview at a time that suits them, with questions relevant to their experience | Completes the full flow, Name through Score card |
| Recruiter / hiring manager | A ranked, comparable view of candidates without running every first round | Reviews score cards, transcripts and recordings |
| Admin (later) | Control over roles, rubrics and question banks | Configures roles and scoring weights |

## User flow

The flow is linear until the candidate picks a format, then both paths converge on the same score card.

```mermaid
flowchart TD
    A[Name] --> B[Role]
    B --> C[Resume PDF upload]
    C --> D[AI reads it]
    D --> E{Video or text?}
    E -- video --> F[Video interview with Ava]
    E -- text --> G[Text interview]
    F --> H[Report]
    G --> H
    F -. 5 integrity warnings .-> X[Fail: cheating suspected]
    G -. 5 integrity warnings .-> X
```

The AI reads the resume before the format choice, so both interview types use the same question plan.

## Functional requirements

### 1. Name

- Text field, required, 2–80 characters; letters, spaces, hyphens and apostrophes allowed.
- Name is used to greet the candidate and label the score card.
- Optional email field to send the score card or a confirmation (see open questions).

### 2. Role

- Candidate picks from a list of open roles, or types one if free entry is enabled.
- Each role maps to a competency profile (skills, seniority, rubric) that shapes questions and scoring.

### 3. Resume upload

- PDF only, max 5 MB, max 10 pages. Drag-and-drop and file picker.
- Show clear errors for wrong type, oversize, password-protected or unreadable files.
- Scanned PDFs fall back to OCR; if text still cannot be extracted, ask the candidate to upload a text-based PDF.

### 4. AI reads the resume

- Extract structured data: work history, education, skills, projects, years of experience.
- Compare it with the role profile to find strengths, gaps and claims worth probing.
- Generate an interview plan of 6–10 questions: roughly 30% resume deep-dives, 40% role competencies, 30% behavioural.
- Show a progress state ("Reading your resume…"); target under 15 seconds.
- The plan is stored with the session for audit and is not shown to the candidate.

### 5. Choose format: video or text

- Two clear options with a one-line description and estimated duration for each.
- Video requires camera and microphone permission; if denied, offer text instead.
- Show consent and recording notice before either interview starts.

### 6a. Video interview

- A Beyond Presence avatar interviewer asks the questions face to face; without a Beyond Presence key, an in-browser voice interviewer asks them aloud with captions.
- Candidate answers on camera; speech is transcribed in real time.
- Up to 2 adaptive follow-ups per question based on the answer.
- Time limit per answer (default 3 minutes) with a visible timer; a short pause triggers the next question.
- Transcript saved for recruiter review; video recording storage is planned for v2.
- Reconnect support: a dropped connection resumes at the last unanswered question.

### 6b. Text interview

- Chat-style interface; the AI asks one question at a time.
- Up to 2 adaptive follow-ups per question.
- Soft word guidance per answer (e.g. 50–300 words) and an optional time limit.
- Pasting is blocked and logged as an integrity warning (see Integrity check).
- Progress saved after every answer so a refresh does not lose work.

### 7. Score card

- Generated within 60 seconds of the last answer.
- Shown to the recruiter in full; candidate view is configurable (see open questions).

### 8. Integrity check (anti-cheating)

The candidate's camera stays on for both formats and is analysed on their device; no video or images are recorded or uploaded. Only a text log of warnings is stored.

| Warning | Trigger |
| --- | --- |
| Face not visible | No face in view for 3 seconds |
| More than one person in view | 2+ faces for 2 seconds |
| Looking away from the screen | Head turned away for 4 seconds |
| Left the interview tab | Tab hidden |
| Switched to another window | Window loses focus for over 1 second |
| Pasted text into an answer | Paste of 15+ characters (the paste is blocked) |
| Exited full screen | Full screen left during the interview |
| Camera turned off or blocked | Camera stops mid-interview |

- The candidate agrees to these rules before starting.
- Each warning shows a pop-up naming the problem and the count (for example “Warning 2 of 5”). The same kind of warning counts at most once every 8 seconds.
- **At 5 warnings the interview stops immediately and is marked Fail, with “Cheating suspected” on the report.** The report lists each warning with its time and question.
- Fewer than 5 warnings are shown on the report as a concern for the recruiter to review.

### 9. Voice answers and avatar

- In both formats the candidate can press the mic and speak; the words appear as editable text before sending.
- Live speech-to-text runs in the browser where supported; otherwise a short clip is transcribed on the server and discarded.
- The video interviewer “Ava” is a Beyond Presence avatar when a key is configured, and an animated illustrated avatar with a synthesised voice otherwise.

### 10. Branding

- No third-party platform or technology names appear anywhere in the product UI, and the landing page does not describe how the system works internally.

## Score card

The score card gives one overall score out of 100, a recommendation band, and the evidence behind each score so a recruiter can trust or override it.

| Dimension | Weight | What it measures |
| --- | --- | --- |
| Role-relevant skills | 30% | Depth and accuracy on the role's core competencies |
| Experience match | 20% | How well resume claims held up under questioning |
| Problem solving | 20% | Structure and reasoning in situational answers |
| Communication | 15% | Clarity, concision and relevance of answers |
| Behavioural fit | 15% | Ownership, collaboration and learning examples |

**Each score card includes**

- Candidate name, role, interview format, date and duration.
- Overall score (0–100) and band: Strong yes (80+), Yes (65–79), Maybe (50–64), No (below 50).
- Per-dimension score (1–5) with 1–2 quoted moments from the transcript as evidence.
- Top 3 strengths and top 3 concerns.
- Suggested questions for the next round.
- Links to the full transcript and, for video, the recording with timestamps.
- Integrity check result with every warning listed; 5 warnings override the score with Fail and “Cheating suspected”.

Weights are defaults per role and editable by an admin. Video and text candidates are scored on the same rubric; delivery signals such as tone or facial expression are not scored.

## Non-functional requirements

**Performance**

- Resume analysis under 15 seconds (p90).
- AI response between questions under 2 seconds for text and under 1.5 seconds before speech begins for video.
- Score card ready within 60 seconds of the final answer.

**Reliability**

- 99.5% uptime for the interview flow.
- Session state saved after every answer; resumable for 24 hours.

**Privacy and security**

- Explicit consent before upload and before recording.
- Resumes, recordings and transcripts encrypted at rest and in transit.
- Default retention of 180 days, configurable; candidates can request deletion.
- Compliance with GDPR and India's DPDP Act 2023; check local rules on automated hiring tools (e.g. NYC Local Law 144) before launching in those markets.

**Fairness**

- Name, photo, gender, age and similar attributes are removed from the scoring input.
- The same rubric applies to video and text formats.
- Quarterly bias audit comparing score distributions across groups where data is available.
- Every score is explainable through quoted evidence, and recruiters can override it with a note.

**Accessibility**

- WCAG 2.1 AA. Text format is always available as an alternative to video.
- Captions in video mode; extra time available on request.

## Technical design

The v1 build is a FastAPI (Python) backend that also serves an HTML/CSS/JS website, with Groq for language, RAG over the resume, VADER sentiment, Beyond Presence for video and MongoDB for history.

| Layer | Choice | Notes |
| --- | --- | --- |
| Website | HTML, CSS, vanilla JS | Landing, sign-in / sign-up, dashboard, interview wizard, score card |
| API | Python, FastAPI | Serves the website and `/api/*`; OpenAPI docs at `/docs` |
| Auth | Email + password, bcrypt, JWT bearer token | 24-hour sessions; every interview is scoped to its user |
| LLM | Groq, `llama-3.3-70b-versatile` (configurable) | JSON-mode calls for resume analysis, question plan, follow-ups, scoring |
| Resume understanding | RAG: PDF text → \~600-char chunks → TF-IDF vector index | Retrieved chunks ground every LLM call; swappable for Atlas Vector Search |
| Video | Beyond Presence managed agent, embedded at bey.chat | Agent prompt holds the RAG question plan; transcript fetched on Finish |
| Video fallback | Browser camera + speech synthesis + speech recognition | Used when no Beyond Presence key is set |
| Sentiment | VADER compound score + hedging-based confidence | Shown per answer and as a trend; never part of the score |
| Database | MongoDB (Motor, async) | Collections `users` and `interviews` (resume chunks, plan, turns, score card) |
| Offline mode | Rule-based questions and scoring | App works without a Groq key; browser-only demo mode when no backend is reachable |

**Request flow**

1. `POST /api/interviews` with name, role and PDF: extract text, chunk, index, analyse the resume and plan 6 questions.
2. `POST /api/interviews/{id}/start` with `video` or `text`: open the first question, or create the Beyond Presence agent.
3. `POST /api/interviews/{id}/answer`: store the answer, run sentiment, decide on one follow-up using retrieved resume evidence, return the next question.
4. `POST /api/interviews/{id}/finish`: score 5 dimensions with quoted evidence, compute the weighted overall score and band, save to MongoDB.
5. `GET /api/interviews`: history and dashboard stats for the signed-in user.

**Configuration** lives in `.env`: `GROQ_API_KEY`, `GROQ_MODEL`, `BEY_API_KEY`, `BEY_AVATAR_ID`, optional `BEY_LLM_API_ID` (to run the avatar on Groq), `MONGODB_URI`, `JWT_SECRET`, `NUM_QUESTIONS`, `MAX_FOLLOWUPS`.

**Known v1 limits**

- Video recordings are not stored; transcripts are.
- TF-IDF retrieval matches words, not meaning; dense embeddings are a v2 upgrade.
- Scanned (image-only) PDFs are rejected; OCR is a v2 upgrade.

## Success metrics

| Metric | Target (first 90 days) |
| --- | --- |
| Completion rate (started → score card) | 75% or higher |
| Median time to complete | Under 30 minutes |
| Recruiter time saved per candidate | 20+ minutes |
| Agreement between AI band and recruiter decision | 80% or higher |
| Candidate satisfaction (post-interview survey) | 4.0 / 5 or higher |
| Resume parse success rate | 98% or higher |
| Score gap between demographic groups | Within 5 points, reviewed quarterly |

## Risks

| Risk | Mitigation |
| --- | --- |
| Biased or unfair scores | Strip identity attributes, one rubric for all formats, quarterly audits, human makes the final call |
| AI hallucinates resume facts or asks irrelevant questions | Ground questions in extracted resume fields; log the interview plan for review |
| Candidates cheat with outside AI tools | Adaptive follow-ups, integrity flags, recruiter review of flagged sessions |
| Candidates find an AI interview impersonal | Warm intro, clear explanation of how it works, text option, satisfaction survey |
| Video costs and latency | Streaming speech pipeline, regional hosting, text as a fallback |
| Legal exposure from automated decisions | No automatic rejection; consent, notices and audit logs |

## Milestones

1. **Phase 1 — MVP (built, Dec 2026):** auth, landing page, full Name → Score flow, RAG resume analysis, Groq questions and follow-ups, text and video interviews (Beyond Presence + browser fallback), sentiment, score card, MongoDB history.
2. **Phase 2 — Hardening (6 weeks):** video recording storage, dense embeddings for RAG, OCR for scanned PDFs, recruiter accounts and candidate invites.
3. **Phase 3 — Scale (4 weeks):** Admin rubric editor, bias audit reports, ATS export.

## Open questions

- [ ] Do candidates see their score card, a summary, or nothing?
- [ ] Is the role list fixed by the company, or can candidates type any role?
- [ ] Should email be collected at the Name step for follow-up?
- [ ] Avatar or voice-only for the video interviewer?
- [ ] Which languages are supported at launch?
- [ ] Can a candidate retake the interview, and after how long?
- [ ] Which markets launch first, and which local hiring-AI rules apply there?
