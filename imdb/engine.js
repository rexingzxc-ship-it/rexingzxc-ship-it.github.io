// Browser re-implementation of the three IMDb sentiment models (TF-IDF + Naive Bayes, TF-IDF + Logistic Regression,
// Embedding + LSTM). Pure functions with no DOM access, so the same file runs in Node for verification.
// The preprocessing mirrors the notebook's clean(): lower-case, strip HTML tags, drop non-letters, drop stop-words
// and 1-character tokens.

export function cleanTokens(text, stop) {
  const t = text.toLowerCase().replace(/<[^>]+>/g, ' ').replace(/[^a-z\s]/g, ' ');
  const out = [];
  for (const w of t.split(/\s+/)) if (w.length > 1 && !stop.has(w)) out.push(w);
  return out;
}

// ---------------------------------------------------------------- TF-IDF (sklearn: sublinear_tf, l2 norm, 1-2 grams)
export class Linear {
  constructor(d) {
    this.index = new Map(d.vocab.map((t, i) => [t, i]));
    this.vocab = d.vocab;
    this.idf = d.idf;
    this.coef = d.lr.coef; this.intercept = d.lr.intercept;
    this.lp0 = d.nb.logprob[0]; this.lp1 = d.nb.logprob[1]; this.prior = d.nb.prior;
  }

  // Returns the sparse TF-IDF vector as parallel arrays, plus which terms came from which token positions.
  vectorise(tokens) {
    const counts = new Map();
    const bump = (term) => { const i = this.index.get(term); if (i !== undefined) counts.set(i, (counts.get(i) || 0) + 1); };
    for (let k = 0; k < tokens.length; k++) {
      bump(tokens[k]);
      if (k + 1 < tokens.length) bump(tokens[k] + ' ' + tokens[k + 1]);
    }
    const ids = [], vals = [];
    let norm = 0;
    for (const [i, tf] of counts) { const w = (1 + Math.log(tf)) * this.idf[i]; ids.push(i); vals.push(w); norm += w * w; }
    norm = Math.sqrt(norm);
    if (norm > 0) for (let k = 0; k < vals.length; k++) vals[k] /= norm;
    return { ids, vals };
  }

  predict(tokens) {
    const { ids, vals } = this.vectorise(tokens);
    let z = this.intercept, j0 = this.prior[0], j1 = this.prior[1];
    for (let k = 0; k < ids.length; k++) {
      const i = ids[k], x = vals[k];
      z += this.coef[i] * x; j0 += this.lp0[i] * x; j1 += this.lp1[i] * x;
    }
    const m = Math.max(j0, j1);
    const e0 = Math.exp(j0 - m), e1 = Math.exp(j1 - m);
    return { lr: 1 / (1 + Math.exp(-z)), nb: e1 / (e0 + e1), lrLogit: z, nbLogit: j1 - j0, nTerms: ids.length };
  }

  // Per-token contribution to each model's logit. A term's total weight is shared evenly across its occurrences, and a
  // bigram's share is split between its two tokens, so the per-token numbers add up to the model's logit (minus the bias).
  contributions(tokens) {
    const { ids, vals } = this.vectorise(tokens);
    const x = new Map(ids.map((i, k) => [i, vals[k]]));
    const n = tokens.length;
    const occ = new Map();
    const spots = [];                                                          // [termIndex, tokenPositions[]]
    const note = (term, pos) => { const i = this.index.get(term); if (i === undefined) return; occ.set(i, (occ.get(i) || 0) + 1); spots.push([i, pos]); };
    for (let k = 0; k < n; k++) { note(tokens[k], [k]); if (k + 1 < n) note(tokens[k] + ' ' + tokens[k + 1], [k, k + 1]); }
    const lr = new Float64Array(n), nb = new Float64Array(n);
    for (const [i, pos] of spots) {
      const w = x.get(i) / occ.get(i) / pos.length;
      for (const p of pos) { lr[p] += this.coef[i] * w; nb[p] += (this.lp1[i] - this.lp0[i]) * w; }
    }
    return { lr, nb };
  }
}

// ---------------------------------------------------------------- LSTM (Keras gate order: input, forget, cell, output)
const sig = (x) => 1 / (1 + Math.exp(-x));

export class Lstm {
  constructor(meta, buffer) {
    this.meta = meta;
    const L = meta.layout;
    const f32 = (n) => new Float32Array(buffer, L[n].offset, L[n].bytes / 4);
    this.embQ = new Int8Array(buffer, L.emb_q.offset, L.emb_q.bytes);
    this.embScale = f32('emb_scale');
    this.K = f32('kernel'); this.R = f32('recurrent'); this.b = f32('bias');
    this.d1w = f32('d1_w'); this.d1b = f32('d1_b'); this.d2w = f32('d2_w'); this.d2b = f32('d2_b');
    this.U = meta.units; this.G = meta.units * 4; this.E = meta.emb;
    this._xk = new Map();
  }

  ids(tokens) {
    const wi = this.meta.word_index, oov = this.meta.oov;
    let ids = tokens.map((w) => (wi[w] !== undefined ? wi[w] : oov));
    if (ids.length > this.meta.maxlen) ids = ids.slice(-this.meta.maxlen);   // truncating='pre' keeps the end
    return ids;
  }

  // bias + embedding . kernel for one word id (cached; it doesn't depend on the recurrent state)
  xk(id) {
    let v = this._xk.get(id);
    if (v) return v;
    const { G, E, K, b } = this;
    v = new Float32Array(G); v.set(b);
    const s = this.embScale[id], base = id * E;
    for (let k = 0; k < E; k++) {
      const x = this.embQ[base + k] * s; if (x === 0) continue;
      const row = k * G;
      for (let j = 0; j < G; j++) v[j] += x * K[row + j];
    }
    this._xk.set(id, v);
    return v;
  }

  step(h, c, id) {
    const { U, G, R } = this;
    const z = Float32Array.from(this.xk(id));
    for (let k = 0; k < U; k++) {
      const hk = h[k]; if (hk === 0) continue;
      const row = k * G;
      for (let j = 0; j < G; j++) z[j] += hk * R[row + j];
    }
    for (let j = 0; j < U; j++) {
      const i = sig(z[j]), f = sig(z[U + j]), g = Math.tanh(z[2 * U + j]), o = sig(z[3 * U + j]);
      c[j] = f * c[j] + i * g;
      h[j] = o * Math.tanh(c[j]);
    }
  }

  head(h) {
    const { U } = this, D = this.meta.dense;
    const a = new Float32Array(D);
    for (let j = 0; j < D; j++) a[j] = this.d1b[j];
    for (let k = 0; k < U; k++) { const hk = h[k]; for (let j = 0; j < D; j++) a[j] += hk * this.d1w[k * D + j]; }
    let z = this.d2b[0];
    for (let j = 0; j < D; j++) z += Math.max(0, a[j]) * this.d2w[j];
    return z;                                                                 // logit
  }

  // Padding is masked in the Keras model, so only the real tokens are run.
  logit(ids) {
    const h = new Float32Array(this.U), c = new Float32Array(this.U);
    for (const id of ids) this.step(h, c, id);
    return this.head(h);
  }
  predict(tokens) { const z = this.logit(this.ids(tokens)); return { p: sig(z), logit: z, nTokens: Math.min(tokens.length, this.meta.maxlen) }; }

  // Occlusion: how much does the logit change if one word is deleted? Prefix states are reused, so deleting word t
  // only recomputes from t onward. Calls onProgress(done,total) and yields to the page between chunks.
  async occlusion(tokens, onProgress) {
    const ids = this.ids(tokens), n = ids.length;
    const offset = tokens.length - n;                                         // tokens cut off by truncation get 0
    const hs = [new Float32Array(this.U)], cs = [new Float32Array(this.U)];
    for (let t = 0; t < n; t++) {
      const h = Float32Array.from(hs[t]), c = Float32Array.from(cs[t]);
      this.step(h, c, ids[t]); hs.push(h); cs.push(c);
    }
    const full = this.head(hs[n]);
    const out = new Float64Array(tokens.length);
    let last = performance.now();
    for (let t = 0; t < n; t++) {
      const h = Float32Array.from(hs[t]), c = Float32Array.from(cs[t]);
      for (let u = t + 1; u < n; u++) this.step(h, c, ids[u]);
      out[offset + t] = full - this.head(h);
      if (performance.now() - last > 30) { last = performance.now(); if (onProgress) onProgress(t + 1, n); await new Promise((r) => setTimeout(r, 0)); }
    }
    if (onProgress) onProgress(n, n);
    return out;
  }
}
