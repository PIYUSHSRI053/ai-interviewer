/* Integrity monitor. Watches the webcam on-device (nothing is recorded or uploaded) and
   browser events, and logs suspected cheating as warnings. At 5 warnings the server ends
   the interview and marks it Fail. */
(function () {
  const VENDOR = 'vendor/face-api/';
  const COOLDOWN_MS = 8000;            // same kind of warning at most once per 8 s
  const NO_FACE_MS = 3000, MULTI_MS = 2000, AWAY_MS = 4000;
  const SETTLE_MS = 2500;              // focus / full screen settle after a permission prompt closes
  const DEVICES = { 'cell phone': 'Phone', laptop: 'Another laptop' };
  const DEVICE_SCORE = 0.45, DEVICE_HITS = 2, DEVICE_WINDOW = 3;   // seen in 2 of the last 3 checks
  let libPromise = null, detectorPromise = null;

  function loadLib() {
    if (libPromise) return libPromise;
    libPromise = new Promise((res, rej) => {
      if (window.faceapi) return res(window.faceapi);
      const s = document.createElement('script');
      s.src = VENDOR + 'face-api.js';
      s.onload = () => res(window.faceapi);
      s.onerror = () => rej(new Error('face model unavailable'));
      document.head.appendChild(s);
    }).then(async fa => {
      await fa.nets.tinyFaceDetector.loadFromUri(VENDOR + 'model');
      await fa.nets.faceLandmark68TinyNet.loadFromUri(VENDOR + 'model');
      return fa;
    });
    return libPromise;
  }

  /* Object detector that spots phones and other devices. Also runs fully in the browser. */
  function loadDetector() {
    return (detectorPromise ||= (async () => {
      const base = new URL('vendor/object-detector/', document.baseURI).href;
      const { FilesetResolver, ObjectDetector } = await import(base + 'vision_bundle.mjs');
      const files = await FilesetResolver.forVisionTasks(base + 'wasm');
      return ObjectDetector.createFromOptions(files, {
        baseOptions: { modelAssetPath: base + 'efficientdet_lite0.tflite' },
        runningMode: 'VIDEO', scoreThreshold: DEVICE_SCORE, categoryAllowlist: Object.keys(DEVICES),
      });
    })());
  }

  class Proctor {
    /* Ask for camera + microphone before monitoring starts, so the browser's prompt can never
       cause a warning. Returns a camera stream, or null when there is no usable camera.
       Throws a NotAllowedError when the candidate blocks the camera. */
    static async askPermission() {
      const video = { width: 640, height: 480 };
      const md = navigator.mediaDevices;
      if (!md) return null;
      let stream;
      try { stream = await md.getUserMedia({ video, audio: true }); }
      catch {
        // No microphone, or microphone blocked: answers can be typed, so the camera alone is enough.
        try { stream = await md.getUserMedia({ video, audio: false }); }
        catch (e) { if (e && e.name === 'NotAllowedError') throw e; return null; }
      }
      stream.getAudioTracks().forEach(t => { t.stop(); stream.removeTrack(t); });
      return stream;
    }

    constructor({ interviewId, video, onWarning, onEnded, onStatus }) {
      Object.assign(this, { interviewId, video, onWarning, onEnded, onStatus });
      this.last = {}; this.since = {}; this.running = false; this.ended = false;
      this.warnings = 0; this.limit = 5; this.fullscreen = false; this.cameraOk = false;
      this._h = {}; this.prompting = false; this.graceUntil = 0; this.deviceHits = [];
    }

    /* A browser permission prompt takes focus and can close full screen. That is normal, not cheating. */
    prompt(open) {
      if (this.prompting && !open) this.grace(SETTLE_MS);
      this.prompting = open;
    }
    grace(ms) { this.graceUntil = Math.max(this.graceUntil, Date.now() + ms); }
    get excused() { return this.prompting || Date.now() < this.graceUntil; }

    async start(stream) {
      this.running = true;
      this.bindEvents();
      if (!stream) { this.status('Camera unavailable'); return; }
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play().catch(() => { });
      this.cameraOk = true;
      stream.getVideoTracks().forEach(t => (t.onended = () => this.running && this.report('camera_off', 'Camera stopped during the interview')));
      this.status('Camera on · monitoring');
      loadDetector().then(d => { this.detector = d; }).catch(e => console.warn('Device check unavailable', e));
      try { this.fa = await loadLib(); } catch { this.status('Camera on · face check unavailable'); }
      this.loop();
    }

    status(text) { this.onStatus && this.onStatus(text, this.warnings, this.limit); }

    async loop() {
      if (!this.running) return;
      const v = this.video;
      if (this.excused) { this.since = {}; this.deviceHits = []; }
      else if (v.readyState >= 2 && !document.hidden) {
        this.tick = !this.tick;
        if (this.detector && this.tick) this.checkDevices(v);
        if (this.fa) try {
          const opts = new this.fa.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.45 });
          const faces = await this.fa.detectAllFaces(v, opts).withFaceLandmarks(true);
          const t = Date.now();
          this.check('no_face', faces.length === 0, t, NO_FACE_MS, 'No face visible for 3 seconds');
          this.check('multiple_faces', faces.length > 1, t, MULTI_MS, `${faces.length} faces in view`);
          let away = false;
          if (faces.length === 1) {
            const p = faces[0].landmarks.positions;
            const c = (a, b) => { let x = 0, y = 0; for (let i = a; i <= b; i++) { x += p[i].x; y += p[i].y; } const n = b - a + 1; return { x: x / n, y: y / n }; };
            const le = c(36, 41), re = c(42, 47), nose = p[30];
            const mid = { x: (le.x + re.x) / 2, y: (le.y + re.y) / 2 };
            const eye = Math.hypot(re.x - le.x, re.y - le.y) || 1;
            const yaw = (nose.x - mid.x) / eye;
            const pitch = (nose.y - mid.y) / eye;
            away = Math.abs(yaw) > 0.32 || pitch > 1.05 || pitch < 0.2;
          }
          this.check('looking_away', away, t, AWAY_MS, 'Looked away from the screen for 4 seconds');
        } catch { /* skip frame */ }
      }
      this._timer = setTimeout(() => this.loop(), 650);
    }

    checkDevices(v) {
      let seen = null;
      try {
        const found = this.detector.detectForVideo(v, performance.now()).detections;
        if (found.length) seen = DEVICES[found[0].categories[0].categoryName];
      } catch { return; /* skip frame */ }
      this.deviceHits = [...this.deviceHits, seen].slice(-DEVICE_WINDOW);
      if (seen && this.deviceHits.filter(Boolean).length >= DEVICE_HITS) {
        this.deviceHits = [];
        this.report('device_seen', `${seen} visible on camera`);
      }
    }

    check(type, cond, t, holdMs, detail) {
      if (!cond) { delete this.since[type]; return; }
      this.since[type] ??= t;
      if (t - this.since[type] >= holdMs) { this.since[type] = t; this.report(type, detail); }
    }

    bindEvents() {
      const on = (target, ev, fn) => { target.addEventListener(ev, fn, true); (this._h[ev] ||= []).push([target, fn]); };
      on(window, 'pagehide', () => { this.unloading = true; });
      on(window, 'beforeunload', () => { this.unloading = true; });
      on(document, 'visibilitychange', () => { if (document.hidden) setTimeout(() => { if (!this.unloading) this.report('tab_switch', 'Interview tab was hidden'); }, 150); });
      on(window, 'blur', () => { const excused = this.excused; setTimeout(() => {
        if (excused || this.excused) return;                            // browser permission prompt
        const a = document.activeElement;
        const settling = Date.now() - (this.fsChangedAt || 0) < 2500;   // full-screen transitions briefly drop focus
        if (!document.hidden && !document.hasFocus() && !settling && !(a && a.tagName === 'IFRAME')) this.report('window_blur', 'Focus moved to another window');
      }, 1200); });
      on(document, 'paste', e => {
        const text = (e.clipboardData && e.clipboardData.getData('text')) || '';
        if (text.trim().length >= 15) { e.preventDefault(); this.report('paste', `Tried to paste ${text.trim().split(/\s+/).length} words`); }
      });
      on(document, 'fullscreenchange', () => { this.fsChangedAt = Date.now(); if (this.fullscreen && !document.fullscreenElement) {
        this.fullscreen = false;
        this.excused ? this.fullscreenOnClick() : this.report('fullscreen_exit', 'Left full screen');
      } });
      on(document, 'contextmenu', e => e.preventDefault());
    }

    async enterFullscreen() {
      this.fsChangedAt = Date.now();
      try { await document.documentElement.requestFullscreen(); this.fullscreen = true; } catch { this.fullscreen = false; this.fullscreenOnClick(); }
    }
    /* Browsers only allow full screen right after a click, so go back in on the next one. */
    fullscreenOnClick() {
      document.addEventListener('click', () => { if (this.running && !document.fullscreenElement) this.enterFullscreen(); }, { once: true });
    }

    async report(type, detail) {
      if (!this.running || this.ended || this.unloading) return;
      const t = Date.now();
      if (this.last[type] && t - this.last[type] < COOLDOWN_MS) return;
      this.last[type] = t;
      try {
        const r = await window.API.integrity(this.interviewId, type, detail);
        this.warnings = r.warnings; this.limit = r.limit;
        this.status(this.cameraOk ? 'Camera on · monitoring' : 'Camera unavailable');
        if (r.ended || r.flagged) { this.ended = true; this.stop(); this.onEnded && this.onEnded(r); }
        else this.onWarning && this.onWarning({ ...r, type, detail });
      } catch { /* network hiccup: ignore */ }
    }

    stop() {
      this.running = false;
      clearTimeout(this._timer);
      for (const ev in this._h) this._h[ev].forEach(([tg, fn]) => tg.removeEventListener(ev, fn, true));
      this._h = {};
      if (this.stream) this.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
      if (document.fullscreenElement) document.exitFullscreen().catch(() => { });
    }
  }

  /* Voice answers: live browser speech recognition when available, otherwise a short
     audio clip is sent for transcription (processed in memory, never stored). */
  class Voice {
    constructor({ onText, onState, onPrompt }) {
      this.onText = onText; this.onState = onState; this.onPrompt = onPrompt || (() => { });   // onPrompt: browser may be asking for the mic
      this.SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      this.active = false;
    }
    get supported() { return !!this.SR || (!!window.MediaRecorder && !!navigator.mediaDevices); }
    async start(base = '') {
      if (this.active) return;
      if (this.SR) {
        const rec = this.rec = new this.SR();
        rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true;
        const prefix = base ? base.trim() + ' ' : '';
        rec.onresult = e => {
          let fin = '', interim = '';
          for (let i = 0; i < e.results.length; i++) (e.results[i].isFinal ? (fin += e.results[i][0].transcript + ' ') : (interim += e.results[i][0].transcript));
          this.onText((prefix + fin + interim).trim());
        };
        rec.onstart = () => this.onPrompt(false);
        rec.onend = () => { this.onPrompt(false); if (this.active) { try { rec.start(); } catch { this.set(false); } } };
        rec.onerror = e => { this.onPrompt(false); if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.set(false, 'Microphone blocked. Please type your answer.'); } };
        this.onPrompt(true);
        try { rec.start(); this.set(true); } catch { this.onPrompt(false); this.set(false, 'Could not start the microphone.'); }
        return;
      }
      try {
        this.onPrompt(true);
        try { this.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } finally { this.onPrompt(false); }
        this.chunks = []; this.base = base;
        this.mr = new MediaRecorder(this.stream);
        this.mr.ondataavailable = e => e.data.size && this.chunks.push(e.data);
        this.mr.onstop = async () => {
          this.stream.getTracks().forEach(t => t.stop());
          this.onState && this.onState(false, 'Transcribing…');
          try {
            const r = await window.API.transcribe(new Blob(this.chunks, { type: this.mr.mimeType || 'audio/webm' }));
            this.onText(((this.base ? this.base.trim() + ' ' : '') + r.text).trim());
            this.onState && this.onState(false, 'Done. Edit if needed, then send.');
          } catch (err) { this.onState && this.onState(false, err.message); }
        };
        this.mr.start(); this.set(true);
      } catch { this.set(false, 'Microphone blocked. Please type your answer.'); }
    }
    stop() {
      if (!this.active) return;
      this.active = false;
      if (this.rec) { try { this.rec.stop(); } catch { } }
      if (this.mr && this.mr.state !== 'inactive') this.mr.stop();
      this.set(false);
    }
    set(on, msg) { this.active = on; this.onState && this.onState(on, msg); }
  }

  window.Proctor = Proctor;
  window.Voice = Voice;
})();
