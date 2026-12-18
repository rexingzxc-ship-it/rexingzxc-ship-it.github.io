/* OtoDecks web re-implementation: two decks, per-deck filter + 3-band EQ, waveform, playlist. */
import { createChain, setVolume, setFilter, setEq, RANGES, EQ_FREQ, factorToDb } from './chain.js';
import { SYNTH_TRACKS, renderSynth } from './synth.js';

const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mmss = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60); return m + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };

// ------------------------------------------------------------------ audio context (created on first interaction)
let ctx = null;
let master = null;
const decoder = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 44100);   // decode without needing a gesture

function ensureAudio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    decks.forEach((d) => d.attach());
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// ------------------------------------------------------------------ slider definitions (ranges from the original app)
const SLIDERS = [
  { id: 'vol',   label: 'Volume',   step: 0.01, fmt: (v) => v.toFixed(2) },
  { id: 'speed', label: 'Speed',    step: 0.01, fmt: (v) => v.toFixed(2) + '\u00d7' },
  { id: 'freq',  label: 'Filter',   step: 1,    fmt: (v) => (v === 0 ? 'off' : (v < 0 ? 'low-pass ' + Math.round(-v) + ' Hz' : 'high-pass ' + Math.round(v) + ' Hz')) },
];
const EQS = [
  { id: 'low',  label: 'Low',  hz: EQ_FREQ.low,  hzLabel: '300 Hz' },
  { id: 'mid',  label: 'Mid',  hz: EQ_FREQ.mid,  hzLabel: '3 kHz' },
  { id: 'high', label: 'High', hz: EQ_FREQ.high, hzLabel: '4.5 kHz' },
];
const fmtEq = (v) => v.toFixed(2) + '\u00d7 (' + (factorToDb(v) >= 0 ? '+' : '') + factorToDb(v).toFixed(1) + ' dB)';

// ------------------------------------------------------------------ waveform peaks
function computePeaks(buffer, bins) {
  const ch = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) ch.push(buffer.getChannelData(c));
  const len = buffer.length, step = len / bins, peaks = new Float32Array(bins);
  const stride = Math.max(1, Math.floor(step / 96));
  for (let b = 0; b < bins; b++) {
    const from = Math.floor(b * step), to = Math.min(len, Math.floor((b + 1) * step));
    let m = 0;
    for (let i = from; i < to; i += stride) for (let c = 0; c < ch.length; c++) { const v = Math.abs(ch[c][i]); if (v > m) m = v; }
    peaks[b] = m;
  }
  return peaks;
}

// ------------------------------------------------------------------ deck
class Deck {
  constructor(n, root) {
    this.n = n; this.root = root;
    this.buffer = null; this.track = null; this.peaks = null;
    this.src = null; this.chain = null;
    this.offset = 0; this.startedAt = 0; this.playing = false; this.loop = false;
    this.params = { vol: RANGES.vol.def, speed: RANGES.speed.def, freq: RANGES.freq.def, low: 1, mid: 1, high: 1 };
    this.seeking = false;
    this.wave = $('[data-r=wave]', root);
    this.waveImg = null;
    this.bind();
    this.resizeWave();
    this.updateUI();
  }

  attach() {
    this.chain = createChain(ctx);
    this.chain.output.connect(master);
    setVolume(this.chain, this.params.vol);
    setFilter(this.chain, this.params.freq);
    for (const e of EQS) setEq(this.chain, e.id, this.params[e.id]);
  }

  get duration() { return this.buffer ? this.buffer.duration : 0; }

  position() {
    if (!this.buffer) return 0;
    let p = this.offset;
    if (this.playing) p += (ctx.currentTime - this.startedAt) * this.params.speed;
    if (this.loop && this.duration) p %= this.duration;
    return Math.min(p, this.duration);
  }

  load(track) {
    this.stopSource();
    this.playing = false; this.offset = 0;
    this.track = track; this.buffer = track.buffer;
    this.peaks = computePeaks(track.buffer, 900);
    this.renderWave();
    $('[data-r=pos]', this.root).max = String(track.buffer.duration);
    $('[data-r=pos]', this.root).value = '0';
    this.updateUI();
    playlist.render();
  }

  stopSource() {
    if (this.src) { this.src.onended = null; try { this.src.stop(); } catch (e) { /* already stopped */ } this.src.disconnect(); this.src = null; }
  }

  play() {
    if (!this.buffer) return;
    ensureAudio();
    if (this.playing) return;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.loop = this.loop;
    src.playbackRate.value = this.params.speed;
    src.connect(this.chain.input);
    if (this.offset >= this.duration - 0.01) this.offset = 0;
    src.start(0, this.offset);
    this.src = src; this.startedAt = ctx.currentTime; this.playing = true;
    src.onended = () => { if (this.src === src && !this.loop) { this.playing = false; this.offset = 0; this.src = null; this.updateUI(); } };
    this.updateUI();
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.position();
    this.stopSource();
    this.playing = false;
    this.updateUI();
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  seek(p) {
    const was = this.playing;
    if (was) { this.stopSource(); this.playing = false; }
    this.offset = Math.min(Math.max(p, 0), this.duration);
    if (was) this.play();
  }

  setSpeed(r) {
    if (this.playing) { this.offset = this.position(); this.startedAt = ctx.currentTime; this.src.playbackRate.value = r; }
    this.params.speed = r;
  }

  setLoop(on) {
    if (this.playing) { this.offset = this.position(); this.startedAt = ctx.currentTime; }
    this.loop = on;
    if (this.src) this.src.loop = on;
    this.updateUI();
  }

  setParam(id, v) {
    this.params[id] = v;
    if (id === 'speed') this.setSpeed(v);
    else if (this.chain) {
      if (id === 'vol') setVolume(this.chain, v);
      else if (id === 'freq') setFilter(this.chain, v);
      else setEq(this.chain, id, v);
    }
  }

  // ---- UI ----
  bind() {
    const r = this.root;
    $('[data-r=play]', r).addEventListener('click', () => this.toggle());
    $('[data-r=loop]', r).addEventListener('click', () => this.setLoop(!this.loop));
    $('[data-r=load]', r).addEventListener('click', () => $('[data-r=file]', r).click());
    $('[data-r=file]', r).addEventListener('change', async (e) => {
      const added = await addFiles([...e.target.files]);
      if (added[0]) this.load(added[0]);
      e.target.value = '';
    });
    const pos = $('[data-r=pos]', r);
    pos.addEventListener('input', () => { this.seeking = true; this.seek(Number(pos.value)); });
    pos.addEventListener('change', () => { this.seeking = false; });
    $$('[data-s]', r).forEach((input) => {
      const id = input.dataset.s, def = RANGES[id].def;
      const out = $('[data-o=' + id + ']', r);
      const show = () => { const v = Number(input.value); out.textContent = EQS.some((e) => e.id === id) ? fmtEq(v) : SLIDERS.find((s) => s.id === id).fmt(v); };
      input.addEventListener('input', () => { this.setParam(id, Number(input.value)); show(); });
      input.addEventListener('dblclick', () => { input.value = String(def); this.setParam(id, def); show(); });   // double-click resets, like the desktop app
      show();
    });
    // drop audio files straight onto the deck
    r.addEventListener('dragover', (e) => { if ([...(e.dataTransfer.types || [])].includes('Files')) { e.preventDefault(); r.classList.add('drop'); } });
    r.addEventListener('dragleave', () => r.classList.remove('drop'));
    r.addEventListener('drop', async (e) => {
      e.preventDefault(); r.classList.remove('drop');
      const added = await addFiles([...e.dataTransfer.files]);
      if (added[0]) this.load(added[0]);
    });
  }

  updateUI() {
    const r = this.root;
    $('[data-r=title]', r).textContent = this.track ? this.track.title : 'No track loaded';
    $('[data-r=play]', r).textContent = this.playing ? 'Pause' : 'Play';
    $('[data-r=play]', r).disabled = !this.buffer;
    $('[data-r=pos]', r).disabled = !this.buffer;
    const lb = $('[data-r=loop]', r);
    lb.classList.toggle('on', this.loop);
    lb.setAttribute('aria-pressed', String(this.loop));
    r.classList.toggle('is-playing', this.playing);
  }

  resizeWave() {
    const dpr = window.devicePixelRatio || 1, w = this.wave.clientWidth, h = this.wave.clientHeight;
    if (!w) return;
    this.wave.width = Math.round(w * dpr); this.wave.height = Math.round(h * dpr);
    this.dpr = dpr; this.w = w; this.h = h;
    this.renderWave();
  }

  renderWave() {
    if (!this.w) return;
    const off = document.createElement('canvas');
    off.width = this.wave.width; off.height = this.wave.height;
    const g = off.getContext('2d');
    g.scale(this.dpr, this.dpr);
    g.fillStyle = '#0e111a'; g.fillRect(0, 0, this.w, this.h);
    if (this.peaks) {
      const n = this.peaks.length, mid = this.h / 2;
      g.fillStyle = '#4b5a78';
      for (let i = 0; i < this.w; i++) {
        const p = this.peaks[Math.min(n - 1, Math.floor((i / this.w) * n))];
        const hh = Math.max(1, p * mid * 0.95);
        g.fillRect(i, mid - hh, 1, hh * 2);
      }
    } else {
      g.fillStyle = '#626c85'; g.font = '12px Inter, sans-serif'; g.textAlign = 'center';
      g.fillText('Load a track, or drop an audio file here', this.w / 2, this.h / 2 + 4);
    }
    this.waveImg = off;
  }

  draw() {
    if (!this.waveImg) return;
    const g = this.wave.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.waveImg, 0, 0);
    if (!this.buffer) return;
    g.scale(this.dpr, this.dpr);
    const x = (this.position() / this.duration) * this.w;
    g.fillStyle = 'rgba(94, 234, 212, 0.18)'; g.fillRect(0, 0, x, this.h);
    g.fillStyle = '#5eead4'; g.fillRect(Math.max(0, x - 1), 0, 2, this.h);
  }

  tick() {
    this.draw();
    if (!this.buffer) { $('[data-r=time]', this.root).textContent = '0:00 / 0:00'; return; }
    const p = this.position();
    $('[data-r=time]', this.root).textContent = mmss(p) + ' / ' + mmss(this.duration);
    if (!this.seeking) $('[data-r=pos]', this.root).value = String(p);
  }
}

// ------------------------------------------------------------------ playlist
const tracks = [];
let nextId = 1;
const playlist = {
  query: '',
  render() {
    const q = this.query.trim().toLowerCase();
    const hits = tracks.filter((t) => !q || t.title.toLowerCase().includes(q));
    const tb = $('#odTable tbody');
    tb.innerHTML = hits.length ? hits.map((t) => {
      const on1 = decks[0].track === t, on2 = decks[1].track === t;
      return '<tr data-id="' + t.id + '">' +
        '<td><button class="od-load' + (on1 ? ' on' : '') + '" data-deck="0" aria-label="Load into deck 1">1</button></td>' +
        '<td><button class="od-load' + (on2 ? ' on' : '') + '" data-deck="1" aria-label="Load into deck 2">2</button></td>' +
        '<th scope="row">' + esc(t.title) + '</th><td class="num">' + mmss(t.buffer.duration) + '</td><td>' + esc(t.ext) + '</td>' +
        '<td><button class="od-del" data-del="1" ' + (q ? 'disabled title="Delete is disabled while searching, like the desktop app"' : 'aria-label="Delete track"') + '>&times;</button></td></tr>';
    }).join('') : '<tr><td colspan="6" class="od-empty">' + (tracks.length ? 'No tracks match &ldquo;' + esc(this.query) + '&rdquo;.' : 'No tracks yet. Add some or drop audio files here.') + '</td></tr>';
    $('#odCount').textContent = tracks.length + (tracks.length === 1 ? ' track' : ' tracks');
  },
};

function setStatus(msg, kind) {
  const el = $('#odStatus');
  el.textContent = msg; el.className = 'od-status ' + (kind || '');
}

async function addFiles(files) {
  const added = [];
  const audio = files.filter((f) => f.type.startsWith('audio/') || /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|weba)$/i.test(f.name));
  if (files.length && !audio.length) setStatus('That doesn\u2019t look like an audio file.', 'warn');
  for (const f of audio) {
    if (tracks.some((t) => t.title === f.name)) { setStatus('\u201c' + f.name + '\u201d is already in the playlist.', 'warn'); continue; }   // duplicate check, as in the desktop app
    try {
      setStatus('Decoding ' + f.name + '\u2026');
      const buffer = await decoder.decodeAudioData(await f.arrayBuffer());
      const t = { id: nextId++, title: f.name, ext: (f.name.split('.').pop() || '').toLowerCase(), buffer };
      tracks.push(t); added.push(t);
    } catch (err) {
      setStatus('Couldn\u2019t decode \u201c' + f.name + '\u201d. Your browser may not support that format.', 'bad');
    }
  }
  if (added.length) setStatus('Added ' + added.length + (added.length === 1 ? ' track' : ' tracks') + '. Files stay in your browser; nothing is uploaded.');
  playlist.render();
  return added;
}

// ------------------------------------------------------------------ build the page
function deckHTML(n) {
  const rows = SLIDERS.map((s) => {
    const r = RANGES[s.id];
    return '<label class="od-slider"><span class="od-sl-name">' + s.label + '</span>' +
      '<input type="range" data-s="' + s.id + '" min="' + r.min + '" max="' + r.max + '" step="' + s.step + '" value="' + r.def + '"><output data-o="' + s.id + '"></output></label>';
  }).join('');
  const eq = EQS.map((e) => {
    const r = RANGES[e.id];
    return '<label class="od-slider od-eq"><span class="od-sl-name">' + e.label + '<small>' + e.hzLabel + '</small></span>' +
      '<input type="range" data-s="' + e.id + '" min="' + r.min + '" max="' + r.max + '" step="0.01" value="' + r.def + '"><output data-o="' + e.id + '"></output></label>';
  }).join('');
  return '<header class="od-deck-head"><h2>Deck ' + n + '</h2><span class="od-track" data-r="title"></span></header>' +
    '<canvas class="od-wave" data-r="wave" aria-label="Waveform of deck ' + n + '"></canvas>' +
    '<div class="od-pos"><input type="range" data-r="pos" min="0" max="1" step="0.01" value="0" aria-label="Playback position"><span data-r="time"></span></div>' +
    '<div class="od-buttons"><button type="button" class="od-btn primary" data-r="play">Play</button>' +
    '<button type="button" class="od-btn" data-r="loop" aria-pressed="false">Loop</button>' +
    '<button type="button" class="od-btn" data-r="load">Load&hellip;</button>' +
    '<input type="file" data-r="file" accept="audio/*" multiple hidden></div>' +
    '<div class="od-sliders">' + rows + '</div><div class="od-eqhead">Equaliser</div><div class="od-sliders">' + eq + '</div>';
}

const decks = [];
function boot() {
  const wrap = $('#odDecks');
  for (const n of [1, 2]) {
    const el = document.createElement('article');
    el.className = 'od-deck';
    el.innerHTML = deckHTML(n);
    wrap.appendChild(el);
    decks.push(new Deck(n, el));
  }

  // playlist interactions
  $('#odTable').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const t = tracks.find((x) => x.id === Number(tr.dataset.id));
    const load = e.target.closest('.od-load');
    if (load && t) { decks[Number(load.dataset.deck)].load(t); return; }
    if (e.target.closest('[data-del]') && t && !playlist.query.trim()) {
      tracks.splice(tracks.indexOf(t), 1);
      decks.forEach((d) => { if (d.track === t) { d.pause(); d.track = null; d.buffer = null; d.peaks = null; d.renderWave(); d.updateUI(); } });
      playlist.render();
    }
  });
  $('#odSearch').addEventListener('input', (e) => { playlist.query = e.target.value; playlist.render(); });
  $('#odAdd').addEventListener('click', () => $('#odFile').click());
  $('#odFile').addEventListener('change', async (e) => { await addFiles([...e.target.files]); e.target.value = ''; });
  const drop = $('#odPlaylist');
  drop.addEventListener('dragover', (e) => { if ([...(e.dataTransfer.types || [])].includes('Files')) { e.preventDefault(); drop.classList.add('drop'); } });
  drop.addEventListener('dragleave', () => drop.classList.remove('drop'));
  drop.addEventListener('drop', async (e) => { e.preventDefault(); drop.classList.remove('drop'); await addFiles([...e.dataTransfer.files]); });

  window.addEventListener('resize', () => decks.forEach((d) => d.resizeWave()));
  new ResizeObserver(() => decks.forEach((d) => d.resizeWave())).observe(wrap);
  (function frame() { decks.forEach((d) => d.tick()); requestAnimationFrame(frame); })();

  playlist.render();
  loadDemoTracks();
}

async function loadDemoTracks() {
  setStatus('Synthesising demo loops\u2026');
  try {
    for (const spec of SYNTH_TRACKS) {
      const buffer = await renderSynth(spec);
      const t = { id: nextId++, title: spec.title, ext: 'synth', buffer };
      tracks.push(t);
      if (tracks.length === 1) decks[0].load(t);
      if (tracks.length === 2) decks[1].load(t);
      playlist.render();
    }
    setStatus('Ready. Press Play on a deck, or add your own tracks. Files stay in your browser; nothing is uploaded.');
  } catch (err) {
    setStatus('Couldn\u2019t synthesise the demo loops in this browser. You can still add your own tracks.', 'warn');
  }
}

boot();

// Test hook, only with ?debug in the URL: lets automated checks read the engine state directly.
if (new URLSearchParams(location.search).has('debug')) window.__od = { decks, tracks, get ctx() { return ctx; } };
