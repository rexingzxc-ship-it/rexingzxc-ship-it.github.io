/*
 * Data layer for the course-recommender demo.
 *
 * The recommendations were precomputed offline by the hybrid model, so this is a pure lookup:
 * learner records live in 256 static JSON shards, found with FNV-1a(learner_id) % 256 (the same
 * hash the build script uses). No server, no model inference at request time.
 */
(function (global) {
  'use strict';

  const DATA_V = '1';                       // bump after rebuilding the data to bypass browser caches
  let base = 'recommender/data/';
  let ready = null;
  let meta = null;
  let courses = null;
  const shardCache = new Map();

  // ---- helpers ------------------------------------------------------------------------------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n).toLocaleString('en-US');

  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  // Titles are machine-translated from Chinese. Many end in "(autonomy model)" (a self-paced
  // course mode) or a term like "(2019 spring)"; show those as small tags instead of clutter.
  const TERM_RE = /^(?:(?:spring|summer|autumn|fall|winter)\s+)?\d{4}(?:\s+(?:spring|summer|autumn|fall|winter))?$/i;
  const SELF_PACED_RE = /^(?:autonom(?:y|ous)(?:\s+(?:model|mode))?|independent model)$/i;

  function parseTitle(raw) {
    let name = raw.trim();
    const tags = [];
    for (;;) {
      const m = name.match(/\s*\(([^()]*)\)\s*\.?\s*$/);
      if (!m) break;
      const inner = m[1].trim();
      if (SELF_PACED_RE.test(inner)) tags.unshift({ kind: 'mode', label: 'Self-paced', note: '(' + inner + ')' });
      else if (TERM_RE.test(inner)) tags.unshift({ kind: 'term', label: inner, note: '' });
      else break;
      name = name.slice(0, m.index).trim();
    }
    return { name: name || raw.trim(), tags };
  }

  function decorate(c, i) {
    const p = parseTitle(c.t);
    return {
      i, id: c.id, raw: c.t, name: p.name, tags: p.tags,
      school: c.s || '', code: c.c || '', term: c.r || '',
      n: c.n, rel: c.rel || [], top: c.top || [],
      hay: (p.name + ' ' + c.t + ' ' + (c.s || '') + ' ' + (c.c || '')).toLowerCase(),
    };
  }

  async function fetchJSON(path) {
    const res = await fetch(base + path + '?v=' + DATA_V);
    if (!res.ok) throw new Error('Could not load ' + path + ' (' + res.status + ')');
    return res.json();
  }

  // ---- loading ------------------------------------------------------------------------------
  function init(dataBase) {
    if (dataBase) base = dataBase;
    if (!ready) {
      ready = Promise.all([fetchJSON('index.json'), fetchJSON('courses.json')]).then(([m, c]) => {
        meta = m;
        courses = c.courses.map(decorate);
        return { meta, courses };
      }).catch((e) => { ready = null; throw e; });
    }
    return ready;
  }

  function getShard(k) {
    if (!shardCache.has(k)) {
      shardCache.set(k, fetchJSON('s/' + k + '.json').catch((e) => { shardCache.delete(k); throw e; }));
    }
    return shardCache.get(k);
  }

  // ---- learners -------------------------------------------------------------------------------
  function normalizeId(v) {
    let s = String(v || '').trim();
    if (/^\d+$/.test(s)) s = 'U_' + s;
    return s.replace(/^u_/i, 'U_');
  }

  function buildLearner(id, rec) {
    const recs = rec.r.map(([ci, score], idx) => ({ course: courses[ci], score, rank: idx + 1 }));
    const held = rec.x != null ? courses[rec.x] : null;
    let hitRank = null;                                  // null = unknown, 0 = miss, n = rank of the true next course
    if (held) {
      const f = recs.find((r) => r.course.i === held.i);
      hitRank = f ? f.rank : 0;
    }
    return {
      id, recs,
      history: rec.h ? rec.h.map((i) => courses[i]) : null,
      heldout: held, hitRank,
      maxScore: recs.length ? Math.max(...recs.map((r) => r.score)) : 1,
    };
  }

  async function learner(rawId) {
    await init();
    const id = normalizeId(rawId);
    if (!/^U_\d+$/.test(id)) return null;
    const shard = await getShard(fnv1a(id) % meta.shards);
    const rec = shard[id];
    return rec ? buildLearner(id, rec) : null;
  }

  async function randomLearner() {
    await init();
    const shard = await getShard(Math.floor(Math.random() * meta.shards));
    let ids = Object.keys(shard);
    if (meta.has_history) {                              // prefer learners with enough history to look interesting
      const rich = ids.filter((u) => shard[u].h && shard[u].h.length >= 3);
      if (rich.length) ids = rich;
    }
    const id = ids[Math.floor(Math.random() * ids.length)];
    return buildLearner(id, shard[id]);
  }

  // ---- courses -------------------------------------------------------------------------------
  function searchCourses(query, opts) {
    opts = opts || {};
    const tokens = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    let list = courses.filter((c) =>
      (!opts.school || c.school === opts.school) && tokens.every((t) => c.hay.includes(t)));
    list = opts.sort === 'az'
      ? list.sort((a, b) => a.name.localeCompare(b.name))
      : list.sort((a, b) => b.n - a.n);
    return list;
  }

  function schools() {
    const counts = new Map();
    courses.forEach((c) => counts.set(c.school, (counts.get(c.school) || 0) + 1));
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }

  global.RecCore = {
    init, learner, randomLearner, searchCourses, schools, fnv1a, esc, fmt, normalizeId,
    course: (i) => courses[i],
    meta: () => meta,
    sampleIds: () => (meta ? meta.sample : []),
    tagsHtml: (c) => c.tags.map((t) =>
      '<span class="pill pill-' + t.kind + '"' + (t.note ? ' title="Original: ' + esc(t.note) + '"' : '') + '>' + esc(t.label) + '</span>').join(''),
  };
})(window);
