/* Genetic-algorithm case study: 3D replay of recorded PyBullet runs, height plot, results table, fitness curves. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
const DATA = 'data/';
const FPS = 30;                  // replay frame rate (recorded every 8th of 240 Hz physics steps)
const GROUND = -1.0;             // the simulation's ground_level: fitness height = z - GROUND
const SUMMIT_H = 5.0;            // normalised height scoring 100
const CUTOFF_H = 6.0;            // above 1.2 x peak the "flying" penalty applies
const FLOOR_H = 1.0;             // arena floor (z = 0) in fitness-height units
const SPAWN = { evolved: [0, 0, 0.5], foot: [-6.5, 0, 0.5] };
const PALETTE = ['#5eead4', '#a78bfa', '#f472b6', '#fbbf24', '#60a5fa'];

const state = { index: null, scene: null, stats: null, expId: null, mode: 'evolved', rec: null, t: 0, playing: true, speed: 0.5, cam: 'orbit' };
const recCache = new Map();
let gl = null;                   // three.js objects, or null when WebGL is unavailable

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const getJSON = async (path) => {
  const res = await fetch(DATA + path + '?v=1');
  if (!res.ok) throw new Error('Could not load ' + path + ' (' + res.status + ')');
  return res.json();
};
const fmt1 = (n) => Number(n).toFixed(1);

// ------------------------------------------------------------------ summary + outcome wording
function outcomeOf(m) {
  if (m.left_arena_s != null) return { cls: 'bad', text: 'Launched out of the arena at ' + m.left_arena_s.toFixed(1) + ' s' };
  if (m.final_z < -10) return { cls: 'bad', text: 'Fell through the floor' };
  if (m.max_height >= SUMMIT_H) return { cls: 'warn', text: 'Thrown upward, landed in the arena' };
  return { cls: 'ok', text: 'Stayed low' };
}

function buildSummary() {
  const ex = state.index.experiments;
  const perfect = ex.filter((e) => e.modes.evolved.fitness >= 100);
  const left = ex.filter((e) => e.modes.evolved.left_arena_s != null);
  const peaks = perfect.map((e) => e.modes.evolved.max_height);
  const up = ex.filter((e) => e.modes.foot.final_z > 1.5);
  $('#stScore').textContent = perfect.length + ' / ' + ex.length;
  $('#stLeft').textContent = left.length + ' / ' + ex.length;
  if (peaks.length) $('#stBand').textContent = fmt1(Math.min(...peaks)) + '\u2013' + fmt1(Math.max(...peaks));
  $('#stCtl').textContent = up.length + ' / ' + ex.length;
}

// ------------------------------------------------------------------ selectors + table
function buildSelectors() {
  const sel = $('#gaExp');
  const groups = [...new Set(state.index.experiments.map((e) => e.group))];
  sel.innerHTML = groups.map((g) => '<optgroup label="' + esc(g) + '">' +
    state.index.experiments.filter((e) => e.group === g).map((e) => '<option value="' + e.id + '">' + esc(e.label) + '</option>').join('') +
    '</optgroup>').join('');
  sel.addEventListener('change', () => select(sel.value, state.mode));

  $('#gaMode').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) select(state.expId, b.dataset.mode);
  });
  $('#gaSpeed').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-speed]');
    if (!b) return;
    state.speed = Number(b.dataset.speed);
    $$('#gaSpeed button').forEach((x) => x.classList.toggle('on', x === b));
  });
  $('#gaCam').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cam]');
    if (!b) return;
    state.cam = b.dataset.cam;
    $$('#gaCam button').forEach((x) => x.classList.toggle('on', x === b));
    if (state.cam === 'orbit') homeCamera();
  });
  $('#gaPlay').addEventListener('click', () => {
    if (!state.rec) return;
    if (!state.playing && state.t >= duration() - 1e-6) state.t = 0;
    state.playing = !state.playing;
    syncPlayBtn();
  });
  $('#gaRestart').addEventListener('click', () => { state.t = 0; state.playing = true; syncPlayBtn(); });
  $('#gaScrub').addEventListener('input', (e) => { state.playing = false; state.t = Number(e.target.value) / FPS; syncPlayBtn(); });
  $('#gaXray').addEventListener('change', (e) => setXray(e.target.checked));
}

function buildTable() {
  const rows = state.index.experiments.map((e) => {
    const ev = e.modes.evolved, ft = e.modes.foot, o = outcomeOf(ev);
    return '<tr data-id="' + e.id + '"><th scope="row">' + esc(e.label) + '<small>' + esc(e.group) + '</small></th>' +
      '<td class="num">' + fmt1(ev.fitness) + '</td><td class="num">' + ev.max_height.toFixed(2) + '</td>' +
      '<td><span class="ga-pill ' + o.cls + '">' + esc(o.text) + '</span></td>' +
      '<td class="num">' + fmt1(ft.fitness) + '</td><td class="num">' + ft.max_height.toFixed(2) + '</td>' +
      '<td class="num">' + ft.final_z.toFixed(1) + '</td>' +
      '<td><button type="button" class="ga-watch" data-id="' + e.id + '">Watch</button></td></tr>';
  }).join('');
  $('#gaTable tbody').innerHTML = rows;
  $('#gaTable').addEventListener('click', (e) => {
    const b = e.target.closest('.ga-watch');
    if (!b) return;
    select(b.dataset.id, state.mode);
    $('.ga-viewer').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

function markTable() {
  $$('#gaTable tbody tr').forEach((tr) => tr.classList.toggle('sel', tr.dataset.id === state.expId));
}

// ------------------------------------------------------------------ mountain (also used for "inside the mountain" tests)
const mtn = { mesh: null, ray: new THREE.Raycaster(), down: new THREE.Vector3(0, 0, -1) };

function buildMountain() {
  const mg = new THREE.BufferGeometry();
  mg.setAttribute('position', new THREE.Float32BufferAttribute(state.scene.mountain.vertices, 3));
  mg.setIndex(state.scene.mountain.indices);
  mg.computeVertexNormals();
  mtn.mesh = new THREE.Mesh(mg, new THREE.MeshLambertMaterial({ color: 0x4f9f86, flatShading: true, side: THREE.DoubleSide }));
  mtn.mesh.position.z = state.scene.mountain_z;
  mtn.mesh.updateMatrixWorld(true);
  setXray($('#gaXray').checked);
}

function setXray(on) {
  const m = mtn.mesh.material;
  m.transparent = on;
  m.opacity = on ? 0.26 : 1;
  m.depthWrite = !on;
  m.needsUpdate = true;
}

/** World z of the mountain's surface above (x, y), or null outside its footprint. */
function surfaceAt(x, y) {
  mtn.ray.set(new THREE.Vector3(x, y, 30), mtn.down);
  const hit = mtn.ray.intersectObject(mtn.mesh, false)[0];
  return hit ? hit.point.z : null;
}

// ------------------------------------------------------------------ 3D scene
function setup3D() {
  const canvas = $('#gaCanvas');
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  } catch (err) {
    canvas.hidden = true;
    $('#gaFallback').hidden = false;
    $('#gaLoading').hidden = true;
    return;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0e14);
  const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 1200);
  camera.up.set(0, 0, 1);                         // PyBullet is Z-up; keep its coordinates as they are
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.62;

  scene.add(new THREE.AmbientLight(0xffffff, 1.05));
  const sun = new THREE.DirectionalLight(0xffffff, 1.9);
  sun.position.set(8, -10, 22);
  scene.add(sun);

  const A = state.scene.arena;
  // floor + four 1-unit-tall walls, exactly as in the original arena
  const floor = new THREE.Mesh(new THREE.BoxGeometry(A.size, A.size, A.floor_half_thickness * 2), new THREE.MeshLambertMaterial({ color: 0xd9c94e }));
  floor.position.z = -A.floor_half_thickness;
  scene.add(floor);
  const wallMat = new THREE.MeshLambertMaterial({ color: 0xb7bac4 });
  const wall = (sx, sy, x, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, A.wall_height), wallMat); m.position.set(x, y, A.wall_height / 2); scene.add(m); };
  wall(A.size, A.wall_thickness, 0, A.size / 2);
  wall(A.size, A.wall_thickness, 0, -A.size / 2);
  wall(A.wall_thickness, A.size, A.size / 2, 0);
  wall(A.wall_thickness, A.size, -A.size / 2, 0);

  scene.add(mtn.mesh);

  const group = new THREE.Group();
  scene.add(group);

  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 400), 3));
  trailGeo.setDrawRange(0, 0);
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0xf472b6 }));
  trail.frustumCulled = false;
  scene.add(trail);

  const marker = new THREE.Mesh(new THREE.RingGeometry(0.35, 0.5, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.85 }));
  scene.add(marker);

  gl = { renderer, scene, camera, controls, group, trail, trailGeo, marker, meshes: [], q0: new THREE.Quaternion(), q1: new THREE.Quaternion() };
  const stage = $('.ga-stage');
  const resize = () => {
    const w = stage.clientWidth, h = stage.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(stage);
  resize();
  homeCamera();
  $('#gaLoading').hidden = true;
}

function homeCamera() {
  if (!gl) return;
  gl.camera.position.set(15, -17, 11);
  gl.controls.target.set(0, 0, 1.6);
  gl.controls.update();
}

function buildCreature(rec) {
  if (!gl) return;
  gl.meshes.forEach((m) => { gl.group.remove(m); m.geometry.dispose(); m.material.dispose(); });
  gl.meshes = rec.links.map((link, i) => {
    const geo = new THREE.CylinderGeometry(link.r, link.r, link.l, 28);
    geo.rotateX(Math.PI / 2);                     // URDF cylinders run along local Z; three.js cylinders along Y
    const color = new THREE.Color().setHSL(i === 0 ? 0.0 : 0.52 + i * 0.11, i === 0 ? 0.0 : 0.65, i === 0 ? 0.92 : 0.6);
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color }));
    gl.group.add(mesh);
    return mesh;
  });
  const n = rec.frames.length;
  const pos = gl.trailGeo.attributes.position;
  for (let i = 0; i < n; i++) pos.setXYZ(i, rec.frames[i][0][0], rec.frames[i][0][1], rec.frames[i][0][2]);
  pos.needsUpdate = true;
  const s = SPAWN[state.mode];
  gl.marker.position.set(s[0], s[1], 0.02);
}

// ------------------------------------------------------------------ playback
const duration = () => (state.rec ? (state.rec.frames.length - 1) / FPS : 0);

function poseAt(tSec) {
  const frames = state.rec.frames;
  const f = Math.min(Math.max(tSec * FPS, 0), frames.length - 1);
  const i = Math.floor(f), j = Math.min(i + 1, frames.length - 1), a = f - i;
  return { i, j, a, f0: frames[i], f1: frames[j] };
}

function applyFrame(tSec) {
  const { i, a, f0, f1 } = poseAt(tSec);
  if (gl) {
    for (let k = 0; k < gl.meshes.length; k++) {
      const p0 = f0[k], p1 = f1[k], m = gl.meshes[k];
      m.position.set(p0[0] + (p1[0] - p0[0]) * a, p0[1] + (p1[1] - p0[1]) * a, p0[2] + (p1[2] - p0[2]) * a);
      gl.q0.set(p0[3], p0[4], p0[5], p0[6]);
      gl.q1.set(p1[3], p1[4], p1[5], p1[6]);
      m.quaternion.copy(gl.q0).slerp(gl.q1, a);
    }
    gl.trailGeo.setDrawRange(0, i + 1);
    if (state.cam === 'follow') {
      const b = gl.meshes[0].position;
      const target = new THREE.Vector3(b.x, b.y, Math.max(b.z, -2));
      const prev = gl.controls.target.clone();
      gl.controls.target.lerp(target, 0.2);
      gl.camera.position.add(gl.controls.target.clone().sub(prev));
    }
  }
  return f0[0][2] + (f1[0][2] - f0[0][2]) * a;     // base z, for the readouts
}

function syncPlayBtn() {
  const atEnd = state.t >= duration() - 1e-6 && !state.playing;
  $('#gaPlay').textContent = state.playing ? 'Pause' : (atEnd ? 'Replay' : 'Play');
}

function statusFor(x, y, z) {
  if (z < GROUND) return ['Below the floor', 'bad'];
  if (Math.abs(x) > 10.5 || Math.abs(y) > 10.5) return ['Outside the arena', 'bad'];
  const surf = surfaceAt(x, y);
  if (surf !== null && z < surf - 0.2) return ['Inside the mountain', 'bad'];
  if (z - GROUND > CUTOFF_H) return ['Above the flying cutoff', 'bad'];
  if (z - GROUND > SUMMIT_H) return ['In the full-marks band', 'warn'];
  return ['In the arena', 'ok'];
}

let peakSoFar = 0, lastDrawT = -1;
function updateReadouts(z, x, y) {
  const h = z - GROUND;
  $('#roT').textContent = state.t.toFixed(2) + ' s';
  $('#roH').textContent = h.toFixed(2);
  const i = Math.floor(state.t * FPS);
  let mx = -1e9;
  for (let k = 0; k <= i && k < state.rec.frames.length; k++) mx = Math.max(mx, state.rec.frames[k][0][2] - GROUND);
  peakSoFar = mx;
  $('#roP').textContent = mx.toFixed(2);
  const [txt, cls] = statusFor(x, y, z);
  const badge = $('#gaStatus');
  badge.textContent = txt;
  badge.className = 'ga-hud-badge ' + cls;
  $('#gaScrub').value = String(Math.min(Math.round(state.t * FPS), state.rec.frames.length - 1));
}

let lastNow = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - lastNow) / 1000, 0.1);
  lastNow = now;
  if (state.rec) {
    if (state.playing) {
      state.t = Math.min(state.t + dt * state.speed, duration());
      if (state.t >= duration()) { state.playing = false; syncPlayBtn(); }
    }
    const z = applyFrame(state.t);
    const { f0, f1, a } = poseAt(state.t);
    const x = f0[0][0] + (f1[0][0] - f0[0][0]) * a, y = f0[0][1] + (f1[0][1] - f0[0][1]) * a;
    updateReadouts(z, x, y);
    if (state.t !== lastDrawT) { drawPlot(); lastDrawT = state.t; }
  }
  if (gl) { gl.controls.update(); gl.renderer.render(gl.scene, gl.camera); }
}

// ------------------------------------------------------------------ choosing what to watch
async function loadRecording(file) {
  if (!recCache.has(file)) recCache.set(file, getJSON(file));
  return recCache.get(file);
}

function captionFor(exp, mode, rec) {
  const m = exp.modes[mode], frames = rec.frames;
  let tPeak = 0, best = -1e9;
  frames.forEach((f, i) => { if (f[0][2] > best) { best = f[0][2]; tPeak = i / FPS; } });
  const peak = m.max_height.toFixed(2);
  if (mode === 'evolved') {
    if (m.left_arena_s != null) return 'Spawned inside the mountain, it is thrown out and over the arena wall at ' + m.left_arena_s.toFixed(1) +
      ' s, peaking at ' + peak + ' (' + (m.max_height >= SUMMIT_H && m.max_height <= CUTOFF_H ? 'inside the 5\u20136 band, so it scores ' + fmt1(m.fitness) : 'scoring ' + fmt1(m.fitness)) +
      '). It then falls for the rest of the run.';
    if (m.final_z < -10) return 'It never reaches the mountain: it falls through the floor, so the logged peak is only ' + peak + ' and it scores ' + fmt1(m.fitness) + '.';
    return 'Spawned inside the mountain, it is thrown ' + peak + ' units up (at ' + tPeak.toFixed(1) + ' s) but lands inside the arena. Score: ' + fmt1(m.fitness) + '.';
  }
  return 'Spawned outside the mountain it peaks at ' + peak + ' at ' + tPeak.toFixed(1) + ' s, then ends the run ' + m.final_z.toFixed(1) +
    ' above the floor. Score: ' + fmt1(m.fitness) + '. ' + (m.final_z > 1.5 ? 'It finishes up the slope.' : 'It does not climb.');
}

async function select(expId, mode) {
  const exp = state.index.experiments.find((e) => e.id === expId) || state.index.experiments[0];
  state.expId = exp.id;
  state.mode = mode === 'foot' ? 'foot' : 'evolved';
  $('#gaExp').value = exp.id;
  $$('#gaMode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.mode));
  markTable();
  history.replaceState(null, '', '#exp=' + exp.id + '&mode=' + state.mode);
  try {
    const rec = await loadRecording(exp.modes[state.mode].file);
    if (state.expId !== exp.id) return;           // a newer choice superseded this one
    state.rec = rec;
    state.t = 0;
    state.playing = true;
    lastDrawT = -1;
    buildCreature(rec);
    $('#gaScrub').max = String(rec.frames.length - 1);
    $('#roF').textContent = fmt1(exp.modes[state.mode].fitness);
    $('#gaCaption').textContent = captionFor(exp, state.mode, rec);
    syncPlayBtn();
    resizePlot();
  } catch (err) {
    $('#gaCaption').textContent = 'Could not load this recording: ' + err.message;
  }
}

// ------------------------------------------------------------------ height-over-time plot
const plot = { dpr: 1, w: 0, h: 240 };
function resizePlot() {
  const cv = $('#gaPlot');
  plot.dpr = window.devicePixelRatio || 1;
  plot.w = cv.clientWidth;
  cv.width = Math.round(plot.w * plot.dpr);
  cv.height = Math.round(plot.h * plot.dpr);
  lastDrawT = -1;
}

function drawPlot() {
  const cv = $('#gaPlot'), ctx = cv.getContext('2d');
  if (!plot.w || !state.rec) return;
  const W = plot.w, H = plot.h, L = 46, R = 14, T = 12, B = 30;
  const yMin = -2, yMax = 8, T_END = duration();
  const X = (t) => L + (t / T_END) * (W - L - R);
  const Y = (v) => T + (1 - (Math.min(Math.max(v, yMin), yMax) - yMin) / (yMax - yMin)) * (H - T - B);
  ctx.setTransform(plot.dpr, 0, 0, plot.dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.font = '11px JetBrains Mono, monospace';

  // scoring zones
  ctx.fillStyle = 'rgba(74, 222, 128, 0.16)';
  ctx.fillRect(L, Y(CUTOFF_H), W - L - R, Y(SUMMIT_H) - Y(CUTOFF_H));
  ctx.fillStyle = 'rgba(244, 114, 182, 0.10)';
  ctx.fillRect(L, Y(yMax), W - L - R, Y(CUTOFF_H) - Y(yMax));
  ctx.fillStyle = '#4ade80'; ctx.textAlign = 'left';
  ctx.fillText('scores 100 (5.0 \u2013 6.0)', L + 8, Y(SUMMIT_H) - 6 - (Y(SUMMIT_H) - Y(CUTOFF_H)) / 2 + 4);
  ctx.fillStyle = '#f472b6';
  ctx.fillText('flying penalty (> 6.0)', L + 8, Y(yMax) + 14);

  // grid + axes
  ctx.strokeStyle = 'rgba(255,255,255,0.08)'; ctx.fillStyle = '#626c85'; ctx.textAlign = 'right';
  for (let v = yMin; v <= yMax; v += 2) { ctx.beginPath(); ctx.moveTo(L, Y(v)); ctx.lineTo(W - R, Y(v)); ctx.stroke(); ctx.fillText(String(v), L - 8, Y(v) + 4); }
  ctx.textAlign = 'center';
  for (let t = 0; t <= T_END; t += 2) ctx.fillText(t + 's', X(t), H - 10);
  ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(217,201,78,0.7)';
  ctx.beginPath(); ctx.moveTo(L, Y(FLOOR_H)); ctx.lineTo(W - R, Y(FLOOR_H)); ctx.stroke();
  ctx.setLineDash([]); ctx.fillStyle = 'rgba(217,201,78,0.9)'; ctx.textAlign = 'right';
  ctx.fillText('arena floor', W - R - 6, Y(FLOOR_H) - 5);

  // the creature's base height over time
  const fr = state.rec.frames;
  ctx.strokeStyle = '#5eead4'; ctx.lineWidth = 2; ctx.beginPath();
  let minH = 1e9;
  fr.forEach((f, i) => { const h = f[0][2] - GROUND; minH = Math.min(minH, h); const x = X(i / FPS), y = Y(h); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke(); ctx.lineWidth = 1;

  // playhead
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath(); ctx.moveTo(X(state.t), T); ctx.lineTo(X(state.t), H - B); ctx.stroke();
  const cur = poseAt(state.t);
  ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(X(state.t), Y(cur.f0[0][2] - GROUND), 4, 0, 6.2832); ctx.fill();

  $('#gaPlotNote').textContent = minH < yMin
    ? 'Plot clipped at ' + yMin + ': after leaving the arena this creature keeps falling, reaching a height of ' + minH.toFixed(0) + ' by the end of the run. Height here is measured from the mountain\u2019s foot, the same as the fitness function.'
    : 'Height is measured from the mountain\u2019s foot, the same as the fitness function.';
}

// ------------------------------------------------------------------ fitness curves
function buildChart() {
  const groups = [...new Set(state.index.experiments.map((e) => e.group))];
  const sel = $('#gaChartGroup');
  sel.innerHTML = groups.map((g) => '<option value="' + esc(g) + '">' + esc(g) + '</option>').join('');
  sel.value = 'Population size';
  sel.addEventListener('change', drawChart);
  drawChart();
}

function drawChart() {
  const g = $('#gaChartGroup').value;
  const exps = state.index.experiments.filter((e) => e.group === g);
  const n = Math.max(...exps.map((e) => state.stats[e.id].best_fitness.length));
  const W = 820, H = 320, L = 44, R = 16, T = 14, B = 34;
  const X = (i) => L + (i / Math.max(n - 1, 1)) * (W - L - R);
  const Y = (v) => T + (1 - v / 100) * (H - T - B);
  let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Fitness per generation">';
  for (let v = 0; v <= 100; v += 25) svg += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(v) + '" y2="' + Y(v) + '" stroke="rgba(255,255,255,0.08)"/><text x="' + (L - 8) + '" y="' + (Y(v) + 4) + '" text-anchor="end">' + v + '</text>';
  const step = n > 35 ? 10 : 5;
  for (let i = 0; i < n; i += step) svg += '<text x="' + X(i) + '" y="' + (H - 12) + '" text-anchor="middle">' + i + '</text>';
  svg += '<text x="' + ((L + W - R) / 2) + '" y="' + (H - 0) + '" text-anchor="middle" class="axl">generation</text>';
  const path = (arr) => arr.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join(' ');
  exps.forEach((e, k) => {
    const s = state.stats[e.id], c = PALETTE[k % PALETTE.length];
    svg += '<path d="' + path(s.mean_fitness) + '" fill="none" stroke="' + c + '" stroke-width="1.6" stroke-dasharray="5 4" opacity="0.75"/>';
    svg += '<path d="' + path(s.best_fitness) + '" fill="none" stroke="' + c + '" stroke-width="2.4"/>';
    svg += '<circle cx="' + X(0) + '" cy="' + Y(s.best_fitness[0]) + '" r="4.5" fill="' + c + '"/>';
  });
  $('#gaChart').innerHTML = svg + '</svg>';
  $('#gaLegend').innerHTML = exps.map((e, k) => '<li><i style="background:' + PALETTE[k % PALETTE.length] + '"></i>' + esc(e.label) +
    '<small>generation&nbsp;0 best: ' + fmt1(state.stats[e.id].best_fitness[0]) + '</small></li>').join('');
}

// ------------------------------------------------------------------ boot
async function init() {
  try {
    const [index, scene, stats] = await Promise.all([getJSON('index.json'), getJSON('scene.json'), getJSON('stats.json')]);
    Object.assign(state, { index, scene, stats });
  } catch (err) {
    $('#gaLoading').textContent = 'Could not load the data: ' + err.message + ' (serve the site over HTTP, not from disk).';
    return;
  }
  buildSummary();
  buildMountain();
  buildSelectors();
  buildTable();
  buildChart();
  setup3D();
  $('#gaLoading').hidden = true;
  const p = new URLSearchParams(location.hash.replace(/^#/, ''));
  await select(p.get('exp') || 'baseline', p.get('mode') || 'evolved');
  window.addEventListener('resize', resizePlot);
  requestAnimationFrame(frame);
}

init();
