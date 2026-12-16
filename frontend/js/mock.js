/* In-browser demo backend. Mirrors the FastAPI endpoints with offline logic:
   real PDF text extraction (pdf.js), TF-IDF retrieval over resume chunks (RAG),
   rule-based question planning, lexicon sentiment analysis and rubric scoring.
   Data lives in localStorage instead of MongoDB. */
(function () {
  const DB_KEY = 'aiv_demo_db';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const now = () => new Date().toISOString();
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const S = () => window.API.store;

  function load() { try { return JSON.parse(S().get(DB_KEY)) || { users: [], interviews: [] }; } catch { return { users: [], interviews: [] }; } }
  function save(db) { S().set(DB_KEY, JSON.stringify(db)); }
  function err(msg) { throw new Error(msg); }
  async function sha(s) {
    try { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
    catch { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return 'h' + h; }
  }
  function me() {
    const t = S().get('aiv_token'); const db = load();
    const u = db.users.find(x => 'demo.' + x.id === t);
    if (!u) err('Not signed in');
    return u;
  }
  const pub = u => ({ id: u.id, name: u.name, email: u.email, created_at: u.created_at });

  /* ---------- PDF + RAG */
  let pdfjs = null;
  async function pdfText(file) {
    if (!pdfjs) {
      await new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
        s.onload = res; s.onerror = () => rej(new Error('Could not load the PDF reader. Check your connection.'));
        document.head.appendChild(s);
      });
      pdfjs = window.pdfjsLib;
      pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }
    let doc;
    try { doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise; }
    catch (e) { err(e && e.name === 'PasswordException' ? 'Password-protected PDFs are not supported.' : 'This file could not be read as a PDF.'); }
    if (doc.numPages > 10) err('Resume is longer than 10 pages.');
    let out = '';
    for (let i = 1; i <= doc.numPages; i++) {
      const p = await doc.getPage(i);
      const c = await p.getTextContent();
      let lastY = null;
      for (const it of c.items) { if (lastY !== null && Math.abs(it.transform[5] - lastY) > 2) out += '\n'; out += it.str + ' '; lastY = it.transform[5]; }
      out += '\n';
    }
    out = out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    if (out.length < 80) err("We couldn't find readable text in this PDF (it may be a scanned image). Please upload a text-based PDF.");
    return out;
  }
  function chunk(text, size = 600, overlap = 120) {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const out = []; let cur = '';
    for (const l of lines) {
      if (cur.length + l.length + 1 > size && cur) { out.push(cur.trim()); cur = cur.slice(-overlap) + ' ' + l; }
      else cur += ' ' + l;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  const STOP = new Set('a an the and or of to in on for with at by from is are was were be been i my me we our you your it this that as have has had do did not but so if'.split(' '));
  const tok = s => (s.toLowerCase().match(/[a-z0-9+#.]+/g) || []).filter(w => !STOP.has(w) && w.length > 1);
  function index(chunks) {
    const docs = chunks.map(tok); const df = {};
    docs.forEach(d => new Set(d).forEach(w => (df[w] = (df[w] || 0) + 1)));
    const N = docs.length;
    const vec = ws => { const tf = {}; ws.forEach(w => (tf[w] = (tf[w] || 0) + 1)); const v = {}; let n = 0;
      for (const w in tf) { const x = (1 + Math.log(tf[w])) * Math.log((1 + N) / (1 + (df[w] || 0)) + 1); v[w] = x; n += x * x; }
      n = Math.sqrt(n) || 1; for (const w in v) v[w] /= n; return v; };
    const vs = docs.map(vec);
    return {
      search(q, k = 3) {
        const qv = vec(tok(q));
        return vs.map((v, i) => { let s = 0; for (const w in qv) if (v[w]) s += qv[w] * v[w]; return { i, s }; })
          .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k).map(x => ({ chunk: chunks[x.i], score: +x.s.toFixed(3) }));
      },
    };
  }

  /* ---------- resume understanding + questions */
  const SKILLS = ['python', 'java', 'javascript', 'typescript', 'react', 'node', 'sql', 'mongodb', 'aws', 'azure', 'gcp', 'docker', 'kubernetes',
    'machine learning', 'deep learning', 'nlp', 'pytorch', 'tensorflow', 'fastapi', 'django', 'flask', 'html', 'css', 'git', 'rest', 'graphql',
    'excel', 'tableau', 'power bi', 'figma', 'c++', 'go', 'rust', 'linux', 'spark', 'pandas', 'data analysis', 'communication', 'leadership',
    'project management', 'agile', 'scrum', 'marketing', 'sales', 'seo', 'ui', 'ux', 'next.js', 'vue', 'angular', 'redis', 'postgresql', 'llm', 'rag'];
  function profileFor(role, text, idx) {
    const lower = text.toLowerCase();
    const skills = SKILLS.filter(s => new RegExp('(^|[^a-z])' + s.replace(/[.+#]/g, m => '\\' + m) + '([^a-z]|$)').test(lower)).slice(0, 12);
    const years = [...lower.matchAll(/(\d{1,2})\+?\s*(?:years|yrs)/g)].map(m => +m[1]);
    const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 30);
    const proj = idx.search('project built developed designed implemented led', 2).map(h => h.chunk.slice(0, 140));
    const roleHits = idx.search(role, 2);
    return {
      summary: (lines.slice(0, 2).join(' ').slice(0, 260)) || `Candidate applying for ${role}.`,
      experience_years: years.length ? Math.max(...years) : 0,
      skills,
      highlights: skills.slice(0, 3).map(s => `Hands-on experience with ${s}`).concat(roleHits.length ? [] : ['Transferable background for this role']).slice(0, 3),
      gaps: roleHits.length ? [] : [`Little in the resume mentions "${role}" directly`],
      probe_points: proj.length ? proj.map(p => p.replace(/\s+/g, ' ') + '…') : skills.slice(0, 3).map(s => `Depth of work with ${s}`),
    };
  }
  function planQuestions(role, p) {
    const s1 = p.skills[0] || 'your main tools', s2 = p.skills[1] || s1;
    return [
      { type: 'resume', text: `Walk me through your background and what draws you to the ${role} role.`, focus: 'motivation and background' },
      { type: 'resume', text: `Your resume mentions ${s1}. Tell me about a project where you used it and what you personally built.`, focus: 'depth of hands-on work' },
      { type: 'competency', text: `What are the most important skills for a ${role}, and where have you shown them?`, focus: 'role understanding' },
      { type: 'competency', text: `Describe a hard problem you solved involving ${s2}. How did you break it down?`, focus: 'problem solving' },
      { type: 'behavioural', text: 'Tell me about a time you disagreed with a teammate. What happened and what did you learn?', focus: 'collaboration' },
      { type: 'behavioural', text: 'Tell me about a time something you owned went wrong. What did you do next?', focus: 'ownership' },
    ].map((q, i) => ({ ...q, id: 'q' + (i + 1) }));
  }

  /* ---------- sentiment (lexicon with negation, like VADER-lite) */
  const POS = { good: 2, great: 3, excellent: 3, love: 3, enjoy: 2, enjoyed: 2, happy: 2, proud: 2, success: 2, successful: 2, improved: 2, improve: 1, learned: 1,
    achieve: 2, achieved: 2, excited: 3, passionate: 3, confident: 2, effective: 2, solved: 2, best: 2, win: 2, helped: 1, growth: 1, positive: 2, fun: 2, glad: 2, reduced: 1, increased: 1, delivered: 2, like: 1 };
  const NEG = { bad: -2, hard: -1, difficult: -1, problem: -1, failed: -2, fail: -2, failure: -2, wrong: -2, hate: -3, frustrated: -2, frustrating: -2, stressed: -2, stress: -2,
    conflict: -1, angry: -2, worried: -2, worse: -2, issue: -1, mistake: -2, unfortunately: -2, poor: -2, struggle: -2, struggled: -2, confused: -2, nervous: -2, boring: -2, slow: -1 };
  const NEGATORS = new Set(['not', "don't", 'never', 'no', "didn't", "wasn't", "isn't", "can't", 'cannot']);
  const HEDGES = ['i think', 'maybe', 'i guess', 'not sure', 'kind of', 'sort of', 'probably', "i don't know", 'perhaps', 'i believe', 'might', 'hopefully'];
  function sentiment(text) {
    const words = text.toLowerCase().match(/[a-z']+/g) || [];
    let sum = 0;
    words.forEach((w, i) => { let v = POS[w] || NEG[w] || 0; if (v && (NEGATORS.has(words[i - 1]) || NEGATORS.has(words[i - 2]))) v *= -0.74; sum += v; });
    const compound = +(sum / Math.sqrt(sum * sum + 15)).toFixed(3);
    const lower = text.toLowerCase();
    const hedges = HEDGES.reduce((n, h) => n + lower.split(h).length - 1, 0);
    const wc = Math.max(words.length, 1);
    return { compound, label: compound >= 0.05 ? 'positive' : compound <= -0.05 ? 'negative' : 'neutral', confidence: +Math.max(0, Math.min(1, 1 - (hedges * 12) / wc)).toFixed(2), word_count: wc };
  }

  /* ---------- scoring */
  const DIMS = [
    { key: 'skills', name: 'Role-relevant skills', weight: 0.30 }, { key: 'experience', name: 'Experience match', weight: 0.20 },
    { key: 'problem_solving', name: 'Problem solving', weight: 0.20 }, { key: 'communication', name: 'Communication', weight: 0.15 },
    { key: 'behavioural', name: 'Behavioural fit', weight: 0.15 },
  ];
  const band = s => (s >= 80 ? 'Strong yes' : s >= 65 ? 'Yes' : s >= 50 ? 'Maybe' : 'No');
  function score(iv) {
    const ans = iv.turns.filter(t => t.answer);
    const lens = ans.map(t => t.answer.split(/\s+/).length);
    const avg = lens.reduce((a, b) => a + b, 0) / (lens.length || 1);
    const base = avg < 25 ? 2 : avg < 60 ? 3 : 4;
    const allText = ans.map(t => t.answer.toLowerCase()).join(' ');
    const hit = iv.profile.skills.filter(s => allText.includes(s)).length;
    const numbers = (allText.match(/\d+\s?(%|percent|x|users|ms|hours|days)/g) || []).length;
    const star = ['situation', 'task', 'result', 'learned', 'because', 'so that', 'impact'].filter(w => allText.includes(w)).length;
    const ev = type => { const t = ans.find(x => x.type === type) || ans[0]; return t ? '"' + t.answer.slice(0, 110).trim() + (t.answer.length > 110 ? '…"' : '"') : ''; };
    const clamp = n => Math.max(1, Math.min(5, n));
    const raw = {
      skills: [clamp(base + (hit >= 2 ? 1 : 0)), ev('competency')],
      experience: [clamp(base + (numbers ? 1 : 0)), ev('resume')],
      problem_solving: [clamp(base + (star >= 2 ? 1 : 0) - (avg < 15 ? 1 : 0)), ev('competency')],
      communication: [clamp(base + (avg >= 40 && avg <= 180 ? 1 : 0)), ev('resume')],
      behavioural: [clamp(base - (ans.length < iv.questions.length ? 1 : 0)), ev('behavioural')],
    };
    let total = 0;
    const dimensions = DIMS.map(d => { const [s, e] = raw[d.key]; total += (s / 5) * d.weight * 100; return { ...d, score: s, evidence: e }; });
    const overall = Math.round(total);
    const sents = ans.map(t => t.sentiment);
    const sAvg = sents.reduce((a, b) => a + b.compound, 0) / (sents.length || 1);
    return {
      overall, band: band(overall), dimensions,
      strengths: [hit ? `Referenced ${hit} resume skill${hit > 1 ? 's' : ''} (${iv.profile.skills.filter(s => allText.includes(s)).slice(0, 3).join(', ')}) in answers` : 'Completed the interview',
        numbers ? 'Quantified impact with concrete numbers' : 'Answered every question asked',
        avg >= 40 ? 'Gave detailed, well-developed answers' : 'Kept answers concise'].slice(0, 3),
      concerns: [avg < 40 ? 'Answers were brief; ask for concrete examples next round.' : null,
        !numbers ? 'Few measurable outcomes mentioned.' : null,
        ans.length < iv.questions.length ? 'Did not answer every planned question.' : null].filter(Boolean),
      next_round_questions: [`Walk through the architecture of your most complex ${iv.profile.skills[0] || ''} project.`.replace('  ', ' '),
        'What trade-offs did you make, and what would you change now?', 'How do you measure the impact of your work?'],
      summary: `${iv.candidate_name} answered ${ans.length} prompt${ans.length === 1 ? '' : 's'} with an average of ${Math.round(avg)} words per answer. ` +
        (numbers ? 'Answers included measurable results, ' : 'Answers had few measurable results, ') +
        (hit ? `and referenced ${hit} skill${hit > 1 ? 's' : ''} from the resume.` : 'and rarely connected back to skills in the resume.'),
      sentiment: { average: +sAvg.toFixed(3), label: sAvg >= 0.05 ? 'positive' : sAvg <= -0.05 ? 'negative' : 'neutral',
        confidence: +(sents.reduce((a, b) => a + b.confidence, 0) / (sents.length || 1)).toFixed(2), trend: sents.map(s => s.compound) },
    };
  }

  function assess(t) {
    const words = t.answer.split(/\s+/).length;
    const nums = /\d/.test(t.answer);
    const example = /(for example|for instance|at \w+|i built|i led|i designed|we built|i created|project)/i.test(t.answer);
    let score = words < 15 ? 1 : words < 30 ? 2 : words < 70 ? 3 : 4;
    if (nums && example && words >= 40) score = 5;
    const note = words < 15 ? 'Very short answer with no concrete example.'
      : words < 30 ? 'Brief answer; needed more detail on what was done and the result.'
      : nums && example ? 'Specific example with a measurable result.'
      : example ? 'Gave a relevant example; could quantify the impact.'
      : 'Reasonable answer but stayed general.';
    return { quick_score: Math.min(5, score), note };
  }
  const INTEGRITY = { no_face: 'Face not visible', multiple_faces: 'More than one person in view', looking_away: 'Looking away from the screen',
    device_seen: 'Phone or other device in view', tab_switch: 'Left the interview tab', window_blur: 'Switched to another window', paste: 'Pasted text into an answer', fullscreen_exit: 'Exited full screen', camera_off: 'Camera turned off or blocked' };
  const integ = iv => { const ev = (iv.integrity && iv.integrity.events) || []; const fl = !!(iv.integrity && iv.integrity.flagged);
    return { warnings: ev.length, limit: 5, flagged: fl, status: fl ? 'flagged' : ev.length ? 'warnings' : 'clean', events: ev }; };
  function complete(iv, flagged) {
    iv.turns = iv.turns.filter(t => t.answer);
    iv.turns.forEach(t => { if (!t.eval) t.eval = assess(t); });
    const r = iv.turns.length ? score(iv) : { overall: 0, band: 'Fail', dimensions: [], strengths: [], concerns: [], next_round_questions: [], summary: '', sentiment: { average: 0, label: 'neutral', confidence: 0, trend: [] } };
    const ig = integ(iv);
    r.integrity = { warnings: ig.warnings, limit: 5, status: ig.status, events: ig.events };
    if (flagged || ig.flagged) {
      r.content_score = r.overall; r.band = 'Fail'; r.cheating_detected = true;
      const kinds = [...new Set(ig.events.map(e => e.label))].sort().join(', ');
      r.concerns = [`Cheating suspected: ${ig.warnings} integrity warnings (${kinds}).`, ...r.concerns.slice(0, 2)];
      r.summary = `Interview stopped and marked FAIL after ${ig.warnings} integrity warnings, indicating likely cheating. ` + (r.summary || '');
    } else {
      r.cheating_detected = false;
      if (ig.warnings) r.concerns = [...r.concerns.slice(0, 2), `${ig.warnings} integrity warning(s) during the interview; review before deciding.`];
    }
    iv.report = r; iv.status = 'completed'; iv.completed_at = now();
  }

  const ser = (iv, full = true) => {
    const o = { id: iv.id, candidate_name: iv.candidate_name, role: iv.role, mode: iv.mode, video_provider: iv.video_provider, status: iv.status,
      created_at: iv.created_at, completed_at: iv.completed_at, started_at: iv.started_at || null, resume_filename: iv.resume.filename, overall: iv.report?.overall ?? null, band: iv.report?.band ?? null,
      answered: new Set(iv.turns.filter(t => t.answer).map(t => t.qid)).size, total_questions: iv.questions.length,
      duration_minutes: iv.started_at && iv.completed_at ? +((new Date(iv.completed_at) - new Date(iv.started_at)) / 60000).toFixed(1) : null,
      integrity_status: integ(iv).status, integrity_warnings: integ(iv).warnings,
      dimensions: (iv.report?.dimensions || []).map(d => ({ key: d.key, name: d.name, score: d.score })),
      strengths: iv.report?.strengths || [], concerns: iv.report?.concerns || [] };
    if (full) {
      const { probe_points, gaps, ...profile } = iv.profile;
      Object.assign(o, { profile, turns: iv.turns.map(t => ({ ...t, eval: undefined, note: t.eval?.note, answer_score: t.eval?.quick_score })), report: iv.report || null, bey: null, integrity: integ(iv) });
    }
    return o;
  };
  const turn = (q, fu = false, text) => ({ qid: q.id, question: text || q.text, type: q.type, focus: q.focus, is_followup: fu, answer: null, sentiment: null, asked_at: now() });
  function find(id) { const db = load(); const u = me(); const iv = db.interviews.find(x => x.id === id && x.user_id === u.id); if (!iv) err('Interview not found'); return { db, iv }; }

  window.MockBackend = {
    async register({ name, email, password }) {
      await sleep(350);
      if (!name || name.trim().length < 2) err('Please enter your name.');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email || '')) err('Please enter a valid email.');
      if ((password || '').length < 8) err('Password must be at least 8 characters.');
      const db = load();
      if (db.users.some(u => u.email === email.toLowerCase())) err('An account with this email already exists. Try signing in.');
      const u = { id: uid(), name: name.trim(), email: email.toLowerCase(), password_hash: await sha(password), created_at: now() };
      db.users.push(u); save(db);
      return { token: 'demo.' + u.id, user: pub(u) };
    },
    async login({ email, password }) {
      await sleep(300);
      const u = load().users.find(x => x.email === (email || '').toLowerCase());
      if (!u || u.password_hash !== (await sha(password || ''))) err('Incorrect email or password.');
      return { token: 'demo.' + u.id, user: pub(u) };
    },
    async demoLogin({ first_name, last_name }) {
      await sleep(300);
      const db = load();
      do { db.demo_count = (db.demo_count || 0) + 1; } while (db.users.some(u => u.email === `demoid${db.demo_count}@demo.com`));
      const u = { id: uid(), name: `${first_name} ${last_name}`, first_name, last_name, email: `demoid${db.demo_count}@demo.com`, password_hash: '', is_demo: true, created_at: now() };
      db.users.push(u); save(db);
      return { token: 'demo.' + u.id, user: pub(u) };
    },
    async me() { return pub(me()); },
    async createInterview({ candidate_name, role, file }) {
      const u = me();
      if (!file || !/\.pdf$/i.test(file.name)) err('Please upload your resume as a PDF.');
      if (file.size > 5 * 1024 * 1024) err('Resume must be under 5 MB.');
      const text = await pdfText(file);
      const chunks = chunk(text); const idx = index(chunks);
      await sleep(700);
      const profile = profileFor(role, text, idx);
      const questions = planQuestions(role, profile);
      const iv = { id: uid(), user_id: u.id, candidate_name: candidate_name.trim(), role: role.trim(), mode: null, video_provider: null,
        resume: { filename: file.name, chunks }, profile, questions, turns: [], status: 'ready', created_at: now() };
      const db = load(); db.interviews.push(iv); save(db);
      return { ...ser(iv), video_available: 'browser' };
    },
    async start(id, mode) {
      const { db, iv } = find(id);
      if (iv.status === 'ready') { iv.mode = mode; iv.status = 'in_progress'; iv.video_provider = mode === 'video' ? 'browser' : null; iv.turns = [turn(iv.questions[0])]; iv.started_at = now(); iv.integrity = { events: [], flagged: false }; save(db); }
      return ser(iv);
    },
    async answer(id, answer) {
      await sleep(600);
      const { db, iv } = find(id);
      if (iv.status !== 'in_progress') err('This interview is already finished.');
      const t = iv.turns.at(-1);
      if (!t || t.answer !== null) err('No open question to answer.');
      t.answer = answer.trim(); t.answered_at = now(); t.sentiment = sentiment(t.answer); t.eval = assess(t);
      const q = iv.questions.find(x => x.id === t.qid);
      const used = iv.turns.filter(x => x.qid === q.id && x.is_followup).length;
      const words = t.answer.split(/\s+/).length;
      let next = null;
      if (words < 25 && used < 1) {
        const ctx = index(iv.resume.chunks).search(q.text + ' ' + t.answer, 1)[0];
        const hint = ctx && /\d/.test(ctx.chunk) ? ' Your resume mentions measurable results; could you include one?' : '';
        next = turn(q, true, 'Could you give a concrete example: what you did, how, and the result?' + hint);
      } else {
        const asked = new Set(iv.turns.map(x => x.qid)).size;
        if (asked < iv.questions.length) next = turn(iv.questions[asked]);
      }
      if (next) iv.turns.push(next);
      save(db);
      return { sentiment: t.sentiment, next, done: !next, progress: { asked: new Set(iv.turns.map(x => x.qid)).size, total: iv.questions.length } };
    },
    async finish(id) {
      await sleep(900);
      const { db, iv } = find(id);
      if (iv.status !== 'completed') {
        if (!iv.turns.some(t => t.answer)) err('Answer at least one question before finishing.');
        complete(iv, false); save(db);
      }
      return ser(iv);
    },
    async integrity(id, type, detail) {
      const { db, iv } = find(id);
      if (!INTEGRITY[type]) err('Unknown event type');
      if (iv.status !== 'in_progress') { const g = integ(iv); return { warnings: g.warnings, limit: 5, flagged: g.flagged, ended: true }; }
      iv.integrity ||= { events: [], flagged: false };
      iv.integrity.events.push({ type, label: INTEGRITY[type], detail: detail || '', at: now(), question: new Set(iv.turns.map(t => t.qid)).size });
      iv.integrity.flagged = iv.integrity.events.length >= 5;
      let ended = false;
      if (iv.integrity.flagged) { complete(iv, true); ended = true; }
      save(db);
      return { warnings: iv.integrity.events.length, limit: 5, flagged: iv.integrity.flagged, ended, label: INTEGRITY[type] };
    },
    async transcribe() { err('Voice-to-text upload is not available here. Use Chrome or Edge for live voice answers, or type.'); },
    async list() { const u = me(); return load().interviews.filter(x => x.user_id === u.id).sort((a, b) => b.created_at.localeCompare(a.created_at)).map(x => ser(x, false)); },
    async stats() {
      const u = me(); const all = load().interviews.filter(x => x.user_id === u.id); const done = all.filter(x => x.report).map(x => x.report.overall);
      return { total: all.length, completed: done.length, average: done.length ? Math.round(done.reduce((a, b) => a + b, 0) / done.length) : null, best: done.length ? Math.max(...done) : null,
        flagged: all.filter(x => x.report && x.report.cheating_detected).length };
    },
    async get(id) { return ser(find(id).iv); },
    async remove(id) { const { db, iv } = find(id); db.interviews = db.interviews.filter(x => x !== iv); save(db); return { deleted: true }; },
  };
})();
