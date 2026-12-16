/* Shared client: talks to the FastAPI backend, or to the in-browser demo backend
   (js/mock.js) when no backend is reachable (e.g. when the static site is previewed alone). */
(function () {
  const API_BASE = window.AIV_API_BASE || '';
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return store._m[k] ?? null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { store._m[k] = v; } },
    del(k) { try { localStorage.removeItem(k); } catch { delete store._m[k]; } },
    _m: {},
  };

  let modePromise = null;
  function detectMode() {
    if (modePromise) return modePromise;
    modePromise = (async () => {
      if (new URLSearchParams(location.search).has('demo')) return 'demo';
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 2500);
        const r = await fetch(API_BASE + '/api/health', { signal: ctl.signal });
        clearTimeout(t);
        if (r.ok) { const j = await r.json(); if (j && j.ok) { API.health = j; return 'live'; } }
      } catch { /* fall through */ }
      return 'demo';
    })();
    return modePromise;
  }

  async function http(method, path, body, isForm) {
    const headers = {};
    const token = store.get('aiv_token');
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body && !isForm) headers['Content-Type'] = 'application/json';
    const r = await fetch(API_BASE + path, { method, headers, body: isForm ? body : body ? JSON.stringify(body) : undefined });
    let data = null;
    try { data = await r.json(); } catch { /* empty */ }
    if (!r.ok) {
      if (r.status === 401 && !path.startsWith('/api/auth/')) { API.logout(false); location.href = 'auth.html'; }
      const d = data && data.detail;
      const msg = Array.isArray(d) ? d.map(x => (x.loc ? x.loc.at(-1) + ': ' : '') + x.msg).join('; ') : d || `Request failed (${r.status})`;
      throw new Error(msg);
    }
    return data;
  }

  async function call(name, live) {
    const mode = await detectMode();
    if (mode === 'demo') return window.MockBackend[name];
    return live;
  }

  const API = {
    store,
    mode: detectMode,
    async register(name, email, password) { return save(await (await call('register', p => http('POST', '/api/auth/register', p)))({ name, email, password })); },
    async login(email, password) { return save(await (await call('login', p => http('POST', '/api/auth/login', p)))({ email, password })); },
    async demoLogin(first_name, last_name) { return save(await (await call('demoLogin', p => http('POST', '/api/auth/demo', p)))({ first_name, last_name })); },
    async me() { return (await call('me', () => http('GET', '/api/auth/me')))(); },
    async createInterview({ candidate_name, role, file }) {
      const fn = await call('createInterview', () => {
        const fd = new FormData();
        fd.append('candidate_name', candidate_name); fd.append('role', role); fd.append('resume', file);
        return http('POST', '/api/interviews', fd, true);
      });
      return fn({ candidate_name, role, file });
    },
    async start(id, mode) { return (await call('start', () => http('POST', `/api/interviews/${id}/start`, { mode })))(id, mode); },
    async answer(id, answer) { return (await call('answer', () => http('POST', `/api/interviews/${id}/answer`, { answer })))(id, answer); },
    async finish(id) { return (await call('finish', () => http('POST', `/api/interviews/${id}/finish`)))(id); },
    async list() { return (await call('list', () => http('GET', '/api/interviews')))(); },
    async stats() { return (await call('stats', () => http('GET', '/api/interviews/stats/summary')))(); },
    async get(id) { return (await call('get', () => http('GET', `/api/interviews/${id}`)))(id); },
    async integrity(id, type, detail = '') { return (await call('integrity', () => http('POST', `/api/interviews/${id}/integrity`, { type, detail })))(id, type, detail); },
    async transcribe(blob) {
      const fn = await call('transcribe', () => { const fd = new FormData(); fd.append('audio', blob, 'answer.webm'); return http('POST', '/api/transcribe', fd, true); });
      return fn(blob);
    },
    async remove(id) { return (await call('remove', () => http('DELETE', `/api/interviews/${id}`)))(id); },
    user() { try { return JSON.parse(store.get('aiv_user') || 'null'); } catch { return null; } },
    logout(redirect = true) { store.del('aiv_token'); store.del('aiv_user'); if (redirect) location.href = 'index.html'; },
  };

  function save(res) {
    store.set('aiv_token', res.token);
    store.set('aiv_user', JSON.stringify(res.user));
    return res;
  }

  /* ---------- UI helpers shared by pages */
  const UI = {
    logo(size = 34) {
      return `<svg class="logo-svg" width="${size}" height="${size}" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="11" fill="var(--ink)"/><path d="M12 9h16a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4h-8l-6 5v-5h-2a4 4 0 0 1-4-4v-9a4 4 0 0 1 4-4z" fill="var(--gold)"/><path d="M15 17.6l3.6 3.6 6.6-7" fill="none" stroke="var(--ink)" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    },
    esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },
    toast(msg, ms = 2800) {
      let t = document.querySelector('.toast');
      if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
      t.textContent = msg; t.classList.add('show');
      clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), ms);
    },
    date(iso) { return iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''; },
    bandClass(b) { return { 'Strong yes': 'good', Yes: 'good', Maybe: 'warn', No: 'bad' }[b] || ''; },
    sentClass(l) { return { positive: 'good', neutral: '', negative: 'bad' }[l] || ''; },
    sentPill(s) { if (!s) return ''; return `<span class="pill ${UI.sentClass(s.label)}" title="Sentiment ${s.compound}, confidence ${Math.round(s.confidence * 100)}%">${s.label} · ${s.compound > 0 ? '+' : ''}${s.compound}</span>`; },
    async requireAuth() {
      if (!store.get('aiv_token')) { location.href = 'auth.html'; return null; }
      return API.user();
    },
    async banner() {
      const mode = await detectMode();
      if (mode === 'demo' && !document.querySelector('.demo-banner')) {
        const b = document.createElement('div');
        b.className = 'demo-banner';
        b.innerHTML = '<b>Preview mode</b> — your account and interviews are saved in this browser only.';
        document.body.prepend(b);
      }
      return mode;
    },
    nav(active) {
      const u = API.user();
      const el = document.getElementById('nav');
      if (!el) return;
      el.innerHTML = `<div class="wrap">
        <a class="logo" href="index.html" aria-label="AI Interviewer home">${UI.logo()}<span><span class="logo-ai">AI</span> Interviewer</span></a>
        <div class="nav-links">${u ? `
          <a href="dashboard.html" class="hide-sm" ${active === 'dash' ? 'style="color:var(--ink)"' : ''}>Dashboard</a>
          <a href="interview.html" class="btn small gold">New interview</a>
          <span class="user-chip" title="${UI.esc(u.email)}"><span class="avatar">${UI.esc(u.name[0].toUpperCase())}</span><span class="hide-sm">${UI.esc(u.name.split(' ')[0])}</span></span>
          <button class="btn link small" id="logout">Sign out</button>` : `
          <a href="index.html#benefits" class="hide-sm">Why us</a>
          <a href="auth.html">Sign in</a>
          <a href="auth.html?tab=register" class="btn small">Get started</a>`}
        </div></div>`;
      const lo = document.getElementById('logout');
      if (lo) lo.onclick = () => API.logout();
    },
    footer() {
      const el = document.getElementById('footer');
      if (!el) return;
      el.innerHTML = `<div class="wrap foot">
        <span class="foot-logo">${UI.logo(26)}<b>AI Interviewer</b></span>
        <span>© 2026 AI Interviewer · Reports support hiring decisions; they don't replace them.</span>
        <span>Created by <b>Piyush Srivastava</b></span></div>`;
    },
  };

  if (!document.querySelector('link[rel=icon]')) {
    const l = document.createElement('link'); l.rel = 'icon'; l.type = 'image/svg+xml'; l.href = 'favicon.svg'; document.head.appendChild(l);
  }
  window.API = API;
  window.UI = UI;
})();
