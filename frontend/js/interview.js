/* Interview wizard: Name -> Role -> Resume -> Preparing -> Video or text -> Interview -> Report */
(async () => {
  const user = await UI.requireAuth(); if (!user) return;
  UI.nav(); const appMode = await UI.banner();

  const $ = id => document.getElementById(id);
  const STEPS = [['name', 'Name'], ['role', 'Role'], ['resume', 'Resume'], ['reading', 'Preparing'], ['format', 'Format'], ['interview', 'Interview'], ['score', 'Report']];
  const state = { name: user.name, role: '', file: null, iv: null, mode: null };
  let proctor = null;

  function go(step) {
    document.querySelectorAll('.step-panel').forEach(p => p.classList.toggle('hidden', p.dataset.step !== step));
    const key = ['text', 'video'].includes(step) ? 'interview' : step === 'finishing' ? 'score' : step;
    const idx = STEPS.findIndex(s => s[0] === key);
    $('stepper').innerHTML = STEPS.map((s, i) => `<div class="s ${i < idx ? 'done' : i === idx ? 'active' : ''}">${s[1]}</div>`).join('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  document.querySelectorAll('[data-back]').forEach(b => b.onclick = () => go(b.dataset.back));

  /* ---------- continue an existing interview */
  const resumeId = new URLSearchParams(location.search).get('id') || API.store.get('aiv_continue_id');
  API.store.del('aiv_continue_id');
  if (resumeId) {
    try {
      const iv = await API.get(resumeId);
      state.iv = iv;
      if (iv.status === 'completed') { openReport(iv.id, true); return; }
      if (iv.status === 'ready') { showProfile(iv); go('format'); }
      else { go('format'); state.mode = iv.mode; selectFormat(iv.mode); $('start').textContent = 'Resume interview →'; }
    } catch (e) { UI.toast(e.message); go('name'); }
  } else go('name');

  function openReport(id, replace) {
    API.store.set('aiv_last_id', id);
    const url = 'report.html?id=' + id;
    replace ? location.replace(url) : (location.href = url);
  }

  /* ---------- 1. name */
  $('in-name').value = user.name;
  $('next-name').onclick = () => {
    const v = $('in-name').value.trim();
    if (v.length < 2) { $('err-name').textContent = 'Please enter your full name.'; return; }
    $('err-name').textContent = ''; state.name = v; go('role'); $('in-role').focus();
  };
  $('in-name').onkeydown = e => { if (e.key === 'Enter') $('next-name').click(); };

  /* ---------- 2. role */
  const ROLES = ['Software Engineer', 'Frontend Developer', 'Backend Developer', 'Data Scientist', 'Data Analyst', 'ML Engineer', 'Product Manager', 'UI/UX Designer', 'DevOps Engineer'];
  $('roles').innerHTML = ROLES.map(r => `<button class="role-opt" data-role="${r}">${r}</button>`).join('');
  $('roles').onclick = e => {
    const b = e.target.closest('.role-opt'); if (!b) return;
    document.querySelectorAll('.role-opt').forEach(x => x.classList.toggle('sel', x === b));
    $('in-role').value = b.dataset.role;
  };
  $('in-role').oninput = () => document.querySelectorAll('.role-opt').forEach(x => x.classList.toggle('sel', x.dataset.role === $('in-role').value));
  $('next-role').onclick = () => {
    const v = $('in-role').value.trim();
    if (v.length < 2) { $('err-role').textContent = 'Pick a role or type one.'; return; }
    $('err-role').textContent = ''; state.role = v; go('resume');
  };
  $('in-role').onkeydown = e => { if (e.key === 'Enter') $('next-role').click(); };

  /* ---------- 3. resume */
  const drop = $('drop'), fileIn = $('file');
  drop.onclick = () => fileIn.click();
  drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') fileIn.click(); };
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => pick(e.dataTransfer.files[0]));
  fileIn.onchange = () => pick(fileIn.files[0]);
  $('file-clear').onclick = () => { state.file = null; fileIn.value = ''; $('file-row').classList.add('hidden'); drop.classList.remove('hidden'); $('next-resume').disabled = true; };
  function pick(f) {
    $('err-resume').textContent = '';
    if (!f) return;
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { $('err-resume').textContent = 'That file is not a PDF. Please upload your resume as a PDF.'; return; }
    if (f.size > 5 * 1024 * 1024) { $('err-resume').textContent = 'That file is over 5 MB. Please upload a smaller PDF.'; return; }
    state.file = f;
    $('file-name').textContent = f.name; $('file-size').textContent = (f.size / 1024).toFixed(0) + ' KB';
    $('file-row').classList.remove('hidden'); drop.classList.add('hidden'); $('next-resume').disabled = false;
  }

  /* ---------- 4. preparing */
  $('next-resume').onclick = async () => {
    go('reading');
    $('reading').classList.remove('hidden'); $('profile').classList.add('hidden');
    try {
      const iv = await API.createInterview({ candidate_name: state.name, role: state.role, file: state.file });
      state.iv = iv;
      try { history.replaceState(null, '', 'interview.html?id=' + iv.id); } catch { }
      showProfile(iv);
    } catch (e) { go('resume'); $('err-resume').textContent = e.message; }
  };
  function showProfile(iv) {
    const p = iv.profile || {};
    $('reading').classList.add('hidden'); $('profile').classList.remove('hidden');
    $('profile-sub').textContent = `${iv.total_questions} questions for the ${iv.role} role${p.experience_years ? ` · about ${p.experience_years} years of experience` : ''}.`;
    const list = a => (a && a.length ? `<ul>${a.map(x => `<li>${UI.esc(x)}</li>`).join('')}</ul>` : '<p class="small muted" style="margin:0">–</p>');
    $('profile-box').innerHTML = `<h4>About you</h4><p style="margin:0">${UI.esc(p.summary)}</p>
      <h4>Skills</h4><div>${(p.skills || []).map(s => `<span class="chip">${UI.esc(s)}</span>`).join('') || '<span class="small muted">–</span>'}</div>
      <h4>Strengths for this role</h4>${list(p.highlights)}`;
  }
  $('next-profile').onclick = () => go('format');

  /* ---------- 5. format + rules */
  function selectFormat(mode) {
    document.querySelectorAll('.format').forEach(x => x.classList.toggle('sel', x.dataset.mode === mode));
    state.mode = mode; updateStart();
  }
  const updateStart = () => ($('start').disabled = !(state.mode && $('agree').checked));
  document.querySelectorAll('.format').forEach(b => b.onclick = () => { if (state.iv && state.iv.status === 'in_progress') return; selectFormat(b.dataset.mode); });
  $('agree').onchange = updateStart;
  $('start').onclick = async () => {
    $('start').disabled = true; $('start').innerHTML = '<span class="spinner"></span> Starting';
    let stream = null;
    try {
      // Permissions come first: nothing is monitored until the candidate has answered the prompt.
      try { stream = await Proctor.askPermission(); }
      catch (e) { if (appMode === 'live') throw new Error('Your camera is blocked. Allow camera access in the browser, then press Start again.'); }
      const iv = state.iv.status === 'in_progress' ? await API.get(state.iv.id) : await API.start(state.iv.id, state.mode);
      state.iv = iv;
      await startProctor(iv, stream);
      iv.mode === 'text' ? startText(iv) : startVideo(iv);
    } catch (e) { if (stream) stream.getTracks().forEach(t => { t.onended = null; t.stop(); }); UI.toast(e.message, 5000); $('start').disabled = false; $('start').textContent = 'Start interview →'; }
  };

  /* ---------- integrity monitor */
  async function startProctor(iv, stream) {
    const camEl = iv.mode === 'text' ? $('tcam') : iv.video_provider === 'beyond' ? $('bcam') : $('cam');
    const monitors = [$('t-monitor'), $('v-monitor'), $('b-monitor')];
    const paint = (text, w, limit) => monitors.forEach(m => {
      m.textContent = `${w}/${limit} warnings`;
      m.title = text;
      m.className = 'monitor' + (w >= 3 ? ' w3' : w >= 1 ? ' w1' : '');
    });
    const startWarnings = (iv.integrity && iv.integrity.warnings) || 0;
    paint('', startWarnings, 5);
    proctor = new Proctor({
      interviewId: iv.id, video: camEl,
      onStatus: (text, w, limit) => { paint(text, w, limit); const cs = $('cam-status'); if (cs) cs.textContent = text.startsWith('Camera on') ? 'Monitoring · not recorded' : text; },
      onWarning: r => {
        $('warn-count').textContent = `Warning ${r.warnings} of ${r.limit}`;
        $('warn-text').textContent = warnMessage(r.type);
        $('warn-overlay').classList.remove('hidden');
        if (window.speechSynthesis) speechSynthesis.cancel();
      },
      onEnded: () => {
        voice && voice.stop();
        if (window.speechSynthesis) speechSynthesis.cancel();
        $('warn-overlay').classList.add('hidden');
        $('end-overlay').classList.remove('hidden');
        $('end-report').onclick = e => { e.preventDefault(); openReport(state.iv.id); };
      },
    });
    proctor.warnings = startWarnings;
    await proctor.enterFullscreen();
    await proctor.start(stream);
  }
  function warnMessage(type) {
    return {
      no_face: 'We can’t see your face. Sit in front of the camera with your face clearly visible.',
      multiple_faces: 'More than one person is in view. You must take the interview alone.',
      looking_away: 'You looked away from the screen for too long. Keep your eyes on the interview.',
      device_seen: 'A phone or another device is visible. Put it away, out of the camera’s view.',
      tab_switch: 'You left the interview tab. Stay on this page until you finish.',
      window_blur: 'You switched to another window. Stay on this page until you finish.',
      paste: 'Pasting text is not allowed. Type or speak your own answer.',
      fullscreen_exit: 'You left full screen. Please stay in full screen.',
      camera_off: 'Your camera turned off. Keep your camera on for the whole interview.',
    }[type] || 'Please follow the interview rules.';
  }
  $('warn-ok').onclick = () => { $('warn-overlay').classList.add('hidden'); if (proctor && !document.fullscreenElement) proctor.enterFullscreen(); };

  async function finish() {
    if (proctor) proctor.stop();
    voice && voice.stop();
    go('finishing');
    try { const done = await API.finish(state.iv.id); openReport(done.id); }
    catch (e) { UI.toast(e.message, 5000); go(state.iv.mode === 'text' ? 'text' : 'video'); }
  }
  const pct = p => Math.round(((Math.min(p.asked, p.total) - 1) / p.total) * 100);
  function progressOf(turns, total) { return { asked: new Set(turns.map(t => t.qid)).size, total }; }

  /* ---------- voice answers (shared) */
  let voice = null, voiceTarget = null;
  function bindVoice(btn, textarea, statusEl) {
    btn.onclick = () => {
      if (!voice) {
        voice = new Voice({
          onText: t => { if (voiceTarget) { voiceTarget.value = t; voiceTarget.dispatchEvent(new Event('input')); } },
          onPrompt: open => proctor && proctor.prompt(open),
          onState: (on, msg) => {
            document.querySelectorAll('.mic').forEach(m => m.classList.toggle('live', on));
            const st = statusEl || $('wc');
            if (msg) st.textContent = msg; else if (on) st.textContent = 'Listening… press the mic again to stop.';
            if (statusEl && !on && !msg) statusEl.textContent = 'Press the mic and answer out loud.';
            if (!on && !msg && !statusEl) textarea.dispatchEvent(new Event('input'));
          },
        });
      }
      voiceTarget = textarea;
      voice.active ? voice.stop() : voice.start(textarea.value);
    };
  }

  /* ---------- 6a. text interview */
  function startText(iv) {
    go('text');
    $('chat-role').textContent = iv.role;
    $('log').innerHTML = '';
    addAi(`Hi ${iv.candidate_name.split(' ')[0]}, I'm Ava. I'll ask ${iv.total_questions} questions for the ${iv.role} role, with the odd follow-up. You can type or press the mic to speak. Take your time.`, 'Welcome');
    iv.turns.forEach(t => { addAi(t.question, t.is_followup ? 'Follow-up' : 'Question'); if (t.answer) addMe(t.answer); });
    setProg(progressOf(iv.turns, iv.total_questions));
    bindVoice($('t-mic'), $('answer'));
    $('answer').focus();
  }
  function addAi(text, tag) {
    const d = document.createElement('div'); d.className = 'msg ai';
    d.innerHTML = `<span class="tag">${UI.esc(tag || 'Ava')}</span>${UI.esc(text)}`;
    $('log').appendChild(d); $('log').scrollTop = 1e9;
  }
  function addMe(text) { const d = document.createElement('div'); d.className = 'msg me'; d.textContent = text; $('log').appendChild(d); $('log').scrollTop = 1e9; return d; }
  function setProg(p) { $('prog').style.width = Math.max(4, p.pct ?? pct(p)) + '%'; $('prog-label').textContent = `Question ${Math.min(p.asked, p.total)} of ${p.total}`; }
  $('answer').oninput = () => { const n = ($('answer').value.match(/\S+/g) || []).length; $('wc').textContent = `${n} word${n === 1 ? '' : 's'} · aim for 50–300`; };
  $('answer').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('chat-form').requestSubmit(); } };
  $('chat-form').onsubmit = async e => {
    e.preventDefault();
    if (voice && voice.active) voice.stop();
    const text = $('answer').value.trim(); if (!text) return;
    $('answer').value = ''; $('answer').oninput(); $('send').disabled = true;
    const msgEl = addMe(text);
    const typing = document.createElement('div'); typing.className = 'msg ai'; typing.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    $('log').appendChild(typing); $('log').scrollTop = 1e9;
    try {
      const r = await API.answer(state.iv.id, text);
      typing.remove();
      if (r.done) { addAi("That's the last question. Thank you! I'm preparing your report now.", 'Done'); setProg({ asked: r.progress.total, total: r.progress.total, pct: 100 }); setTimeout(finish, 1200); return; }
      addAi(r.next.question, r.next.is_followup ? 'Follow-up' : 'Question');
      setProg(r.progress);
    } catch (err) { typing.remove(); msgEl.remove(); $('answer').value = text; UI.toast(err.message); }
    $('send').disabled = false; $('answer').focus();
  };

  /* ---------- 6b. video interview */
  let current = null;
  async function startVideo(iv) {
    go('video');
    if (iv.video_provider === 'beyond' && iv.bey) {
      $('bey-wrap').classList.remove('hidden'); $('browser-video').classList.add('hidden');
      if (proctor) proctor.grace(30000);   // the video room asks for camera and mic itself while it loads
      $('bey-frame').src = iv.bey.room_url;
      $('bey-finish').onclick = finish;
      return;
    }
    $('cam-name').textContent = iv.candidate_name;
    bindVoice($('mic'), $('v-answer'), $('mic-status'));
    current = iv.turns.at(-1);
    showVideoQ(current, progressOf(iv.turns, iv.total_questions));
  }
  function showVideoQ(t, p) {
    current = t;
    $('v-label').textContent = t.is_followup ? 'Follow-up' : `Question ${p.asked} of ${p.total}`;
    $('vprog').style.width = Math.max(4, pct(p)) + '%';
    $('v-question').textContent = t.question;
    $('v-answer').value = '';
    speak(t.question, true);
  }
  function speak(text, thenListen) {
    voice && voice.stop();
    const ava = $('ava');
    if (!('speechSynthesis' in window)) { if (thenListen) $('mic').click(); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1; u.pitch = 1.08;
    const v = speechSynthesis.getVoices().find(v => /en(-|_)(US|GB|IN)/.test(v.lang) && /female|samantha|zira|google uk english female|aria|jenny/i.test(v.name));
    if (v) u.voice = v;
    ava.classList.add('talking'); $('mic-status').textContent = 'Ava is asking…';
    let done = false;
    const end = () => { if (done) return; done = true; ava.classList.remove('talking'); $('mic-status').textContent = 'Press the mic and answer out loud.'; if (thenListen && $('warn-overlay').classList.contains('hidden') && !$('mic').disabled) $('mic').click(); };
    u.onend = end; u.onerror = end;
    setTimeout(() => { if (!speechSynthesis.speaking) end(); }, 1500 + text.length * 70);
    speechSynthesis.speak(u);
  }
  $('replay').onclick = () => current && speak(current.question, false);
  $('v-send').onclick = async () => {
    voice && voice.stop();
    const text = $('v-answer').value.trim();
    if (!text) { UI.toast('Answer the question first (speak or type).'); return; }
    $('v-send').disabled = true; $('mic-status').textContent = 'Ava is thinking…';
    try {
      const r = await API.answer(state.iv.id, text);
      if (r.done) {
        speak("Thank you, that's the end of the interview. I'm preparing your report now.", false);
        setTimeout(finish, 2500);
        return;
      }
      showVideoQ(r.next, r.progress);
    } catch (e) { UI.toast(e.message); }
    $('v-send').disabled = false;
  };
})();
