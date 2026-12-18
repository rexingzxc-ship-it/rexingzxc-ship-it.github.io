import { cleanTokens, Linear, Lstm } from './engine.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pct = (v, d = 1) => v.toFixed(d) + '%';
const secs = (v) => (v < 0.1 ? 'under 0.1 s' : v < 10 ? v.toFixed(1) + ' s' : Math.round(v) + ' s');
const DATA_V = '1';

const EXAMPLES = [
  { label: 'Clearly positive', text: 'A brilliant, moving film with superb acting and a wonderful script. Worth every minute.' },
  { label: 'Clearly negative', text: 'Boring, poorly written and a complete waste of time. The acting was awful and the ending was terrible.' },
  { label: 'Negation', text: 'This was not a good film. I did not enjoy it and would not recommend it.' },
  { label: 'Sarcasm', text: 'Oh great, another two hours of my life I will never get back. Truly a masterpiece of cinema.' },
  { label: 'Mixed', text: 'The visuals are gorgeous and the soundtrack is lovely, but the plot makes no sense and the characters are dull.' },
];

const MODELS = [
  { id: 'nb', name: 'Naive Bayes', sub: 'TF-IDF · statistical baseline' },
  { id: 'lr', name: 'Logistic Regression', sub: 'TF-IDF · statistical' },
  { id: 'lstm', name: 'LSTM', sub: 'Embeddings · deep learning' },
];

const NEG = new Set(['no', 'nor', 'not', 'don', 'doesn', 'didn', 'isn', 'wasn', 'weren', 'aren', 'haven', 'hasn', 'hadn', 'couldn', 'wouldn', 'shouldn', 'won', 'mustn', 'needn', 'shan', 'mightn', 'ain']);
const state = { meta: null, stop: null, linear: null, lstm: null, text: '', tokens: [], probs: null, explain: 'lr', occCache: new Map(), occRun: 0 };

async function getJSON(name) {
  const r = await fetch(`data/${name}?v=${DATA_V}`);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.json();
}

// ---------------------------------------------------------------- rendering
function renderStats() {
  const m = state.meta, rt = m.retrained;
  const best = Math.max(rt.nb.accuracy, rt.lr.accuracy, rt.lstm.accuracy);
  $('#imStats').innerHTML = `
    <li><strong>${m.dataset.reviews.toLocaleString()}</strong><span>reviews after removing duplicates</span></li>
    <li><strong>${m.dataset.test.toLocaleString()}</strong><span>held-out test reviews, same for all three</span></li>
    <li><strong>${pct(best)}</strong><span>best test accuracy</span></li>
    <li><strong>${Math.round(rt.lstm.train_s / rt.lr.train_s)}&times;</strong><span>longer to train the LSTM than Logistic Regression (this retrain)</span></li>`;
}

function renderModels() {
  const rt = state.meta.retrained;
  $('#imModels').innerHTML = MODELS.map((m) => `
    <article class="im-model idle" id="im-${m.id}">
      <h3>${m.name}<small>${m.sub}</small></h3>
      <div class="im-verdict" data-v>&mdash;</div>
      <div class="im-meter" aria-hidden="true"><i data-pin style="left:50%"></i></div>
      <div class="im-meter-labels"><span>negative</span><span>positive</span></div>
      <div class="im-prob" data-p>Type a review above</div>
      <div class="im-model-meta">Test accuracy ${pct(rt[m.id].accuracy)} &middot; trained in ${secs(rt[m.id].train_s)}</div>
    </article>`).join('');
}

function setCard(id, p, extra) {
  const el = $('#im-' + id), idle = p == null;
  el.classList.toggle('idle', idle);
  el.classList.toggle('pos', !idle && p >= 0.5);
  el.classList.toggle('neg', !idle && p < 0.5);
  $('[data-v]', el).textContent = idle ? '\u2014' : p >= 0.5 ? 'Positive' : 'Negative';
  $('[data-pin]', el).style.left = idle ? '50%' : `${(p * 100).toFixed(1)}%`;
  $('[data-p]', el).textContent = idle ? extra : `${pct(Math.max(p, 1 - p) * 100, 1)} confident${extra ? ' \u00b7 ' + extra : ''}`;
}

function colour(score, max) {
  if (!max) return '';
  const a = Math.min(1, Math.abs(score) / max);
  if (a < 0.04) return '';
  return score > 0 ? `rgba(94,234,212,${(0.12 + a * 0.5).toFixed(2)})` : `rgba(244,114,182,${(0.12 + a * 0.5).toFixed(2)})`;
}

// Splits the raw review into display segments, marking which words survive preprocessing (and so map to tokens).
function segment(text) {
  const segs = [];
  const re = /(<[^>]*>)|([A-Za-z]+)|([\s\S])/g;
  let m, k = 0;
  while ((m = re.exec(text))) {
    if (m[1]) segs.push({ t: /^<br\s*\/?>$/i.test(m[1]) ? '\n' : ' ' });
    else if (m[2]) {
      const w = m[2].toLowerCase();
      if (w.length > 1 && !state.stop.has(w)) segs.push({ t: m[2], tok: k++ });
      else segs.push({ t: m[2], drop: true });
    } else segs.push({ t: m[3] });
  }
  return { segs, kept: k };
}

function drawReview(scores, noteHtml) {
  const { segs, kept } = segment(state.text);
  if (kept !== state.tokens.length) { $('#imReview').textContent = state.text; return; }  // alignment guard
  let max = 0; if (scores) for (const s of scores) max = Math.max(max, Math.abs(s));
  $('#imReview').innerHTML = segs.map((s) => {
    if (s.tok === undefined) return s.drop ? `<span class="im-w drop" title="removed by preprocessing">${esc(s.t)}</span>` : esc(s.t);
    const sc = scores ? scores[s.tok] : 0;
    const bg = scores ? colour(sc, max) : '';
    const tip = scores ? ` title="${esc(s.t.toLowerCase())}: ${sc > 0 ? '+' : ''}${sc.toFixed(2)}"` : '';
    return `<span class="im-w"${bg ? ` style="background:${bg}"` : ''}${tip}>${esc(s.t)}</span>`;
  }).join('');
  if (noteHtml != null) $('#imExplainNote').innerHTML = noteHtml;
  const lost = [...new Set(segs.filter((x) => x.drop && NEG.has(x.t.toLowerCase())).map((x) => x.t.toLowerCase()))];
  const warn = $('#imWarn');
  warn.hidden = !lost.length;
  if (lost.length) warn.innerHTML = `<strong>Negation lost.</strong> Preprocessing removed <em>${lost.map(esc).join(', ')}</em>, so none of the three models ever sees ${lost.length > 1 ? 'those words' : 'that word'}. &ldquo;Not good&rdquo; reaches them as &ldquo;good&rdquo;.`;
}

async function explain() {
  const which = state.explain;
  if (!state.tokens.length) return;
  if (which === 'lstm') {
    if (!state.lstm) { drawReview(null, 'The LSTM is still loading&hellip;'); return; }
    const key = state.text;
    let occ = state.occCache.get(key);
    if (!occ) {
      const run = ++state.occRun;
      drawReview(null, 'Measuring each word&rsquo;s effect on the LSTM&hellip; 0%');
      occ = await state.lstm.occlusion(state.tokens, (d, n) => { if (run === state.occRun) $('#imExplainNote').innerHTML = `Measuring each word&rsquo;s effect on the LSTM&hellip; ${Math.round((d / n) * 100)}%`; });
      if (run !== state.occRun || key !== state.text || state.explain !== 'lstm') return;
      if (state.occCache.size > 20) state.occCache.clear();
      state.occCache.set(key, occ);
    }
    drawReview(occ, 'The LSTM has no word weights to read off, so each word&rsquo;s effect is measured by <strong>deleting it and re-running the network</strong> (occlusion): the colour shows how far that deletion moves the verdict. It is slower and rougher than reading a coefficient.');
  } else {
    const c = state.linear.contributions(state.tokens);
    drawReview(c[which], which === 'lr'
      ? 'Each colour is the word&rsquo;s coefficient times its TF-IDF weight in this review. Bigrams such as &ldquo;must see&rdquo; share their weight between both words.'
      : 'Each colour is how much more likely the word is under &ldquo;positive&rdquo; than &ldquo;negative&rdquo; in training, scaled by its TF-IDF weight in this review.');
  }
}

function analyse() {
  const text = $('#imText').value;
  state.text = text;
  state.tokens = cleanTokens(text, state.stop);
  $('#imCount').textContent = text.trim() ? `${state.tokens.length} words kept after cleaning` : '';
  if (!state.tokens.length) {
    const msg = text.trim() ? 'No usable words left after cleaning' : 'Type a review above';
    for (const m of MODELS) setCard(m.id, null, msg);
    $('#imExplain').hidden = true;
    return;
  }
  const lin = state.linear.predict(state.tokens);
  setCard('nb', lin.nb);
  setCard('lr', lin.lr);
  if (state.lstm) {
    const l = state.lstm.predict(state.tokens);
    setCard('lstm', l.p, l.nTokens < state.tokens.length ? `last ${l.nTokens} words` : '');
  } else setCard('lstm', null, 'Loading the LSTM\u2026');
  $('#imExplain').hidden = false;
  explain();
}

// ---------------------------------------------------------------- results section
function renderResults() {
  const rt = state.meta.retrained;
  const rows = [['nb', 'TF-IDF + Naive Bayes'], ['lr', 'TF-IDF + Logistic Regression'], ['lstm', 'Embedding + LSTM']];
  const cols = ['accuracy', 'precision', 'recall', 'f1'];
  const top = {}; for (const c of cols) top[c] = Math.max(...rows.map(([k]) => rt[k][c]));
  $('#imTable').innerHTML = `<thead><tr><th>Model</th><th>Accuracy</th><th>Precision</th><th>Recall</th><th>F1</th><th>Train time</th></tr></thead><tbody>` +
    rows.map(([k, n]) => `<tr><th scope="row">${n}</th>${cols.map((c) => `<td class="${rt[k][c] === top[c] ? 'best' : ''}">${rt[k][c].toFixed(2)}</td>`).join('')}<td>${secs(rt[k].train_s)}</td></tr>`).join('') + '</tbody>';

  const h = rt.lstm.history; if (!h || !h.accuracy) return;
  const n = h.accuracy.length, W = 560, H = 230, L = 46, R = 34, T = 16, B = 40;
  const all = [...h.accuracy, ...h.val_accuracy].map((v) => v * 100);
  const lo = Math.floor(Math.min(...all) - 1), hi = Math.ceil(Math.max(...all) + 1);
  const x = (i) => L + (n === 1 ? (W - L - R) / 2 : (i / (n - 1)) * (W - L - R));
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const line = (arr, col) => `<polyline fill="none" stroke="${col}" stroke-width="2.4" points="${arr.map((v, i) => `${x(i).toFixed(1)},${y(v * 100).toFixed(1)}`).join(' ')}"/>` +
    arr.map((v, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(v * 100).toFixed(1)}" r="4" fill="${col}"/>`).join('');
  const ticks = []; for (let v = lo; v <= hi; v += (hi - lo > 12 ? 5 : 2)) ticks.push(v);
  const best = rt.lstm.best_epoch;
  $('#imCurve').innerHTML = `<figure style="margin:0"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="LSTM training and validation accuracy by epoch">
    ${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#232a3a"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" fill="#626c85" font-size="11" font-family="JetBrains Mono, monospace">${v}%</text>`).join('')}
    ${h.accuracy.map((_, i) => `<text x="${x(i)}" y="${H - 18}" text-anchor="middle" fill="#626c85" font-size="11" font-family="JetBrains Mono, monospace">epoch ${i + 1}</text>`).join('')}
    ${line(h.accuracy, '#5eead4')}${line(h.val_accuracy, '#a78bfa')}
    <text x="${x(n - 1) - 6}" y="${y(h.accuracy[n - 1] * 100) - 10}" text-anchor="end" fill="#5eead4" font-size="12" font-weight="600">training</text>
    <text x="${x(n - 1) - 6}" y="${y(h.val_accuracy[n - 1] * 100) + 20}" text-anchor="end" fill="#a78bfa" font-size="12" font-weight="600">validation</text>
    <circle cx="${x(best - 1)}" cy="${y(h.val_accuracy[best - 1] * 100)}" r="8" fill="none" stroke="#eef0f6" stroke-width="1.5"/>
  </svg><figcaption>LSTM learning curve from the retrain behind this page. Training accuracy keeps climbing while validation accuracy stays flat and validation loss is lowest at epoch ${best} (circled), so early stopping restores that epoch&rsquo;s weights.</figcaption></figure>`;
}

function renderNotes() {
  const rt = state.meta.retrained, q = rt.lstm_int8;
  $('#imNotes').innerHTML = [
    `<strong>Same pipeline.</strong> The cleaning function, the stratified 80/20 split with seed 42, the TF-IDF settings and every model&rsquo;s hyperparameters are the ones from my notebook. Retraining reproduces its Naive Bayes and Logistic Regression results to the second decimal (${rt.nb.accuracy.toFixed(2)}% and ${rt.lr.accuracy.toFixed(2)}%).`,
    `<strong>The browser matches Python.</strong> I ran this page&rsquo;s JavaScript against the Python models on 400 held-out reviews: the cleaned text was identical every time, no model gave a different verdict, and probabilities differed by less than 0.00001 (the LSTM matched Keras to within 0.000002 on the same compressed weights).`,
    `<strong>The LSTM isn&rsquo;t the identical network.</strong> Neural-net training isn&rsquo;t repeatable bit-for-bit, so the retrain scored ${pct(rt.lstm.accuracy, 2)} where my notebook run scored 89.18%. In both runs Logistic Regression finished ahead and the best LSTM epoch was the first, but with one split and one run each, a gap of a point or so is not a significance-tested result.`,
    `<strong>A real weakness: negation.</strong> My cleaning step removes stop-words, and NLTK&rsquo;s list includes <em>not</em>, <em>no</em> and <em>nor</em>. For every model, &ldquo;not good&rdquo; becomes &ldquo;good&rdquo; (try the Negation example). Keeping negations, or marking the words they flip, is the first thing I would fix.`,
    `<strong>No reviews are shipped.</strong> The page contains only learned weights and a vocabulary of words and word pairs, not the dataset. The example reviews are ones I wrote, and anything you type stays in your browser.`,
    `<strong>Source stays private.</strong> This page is a JavaScript re-implementation of inference, not my coursework notebook.`,
  ].map((h) => `<li>${h}</li>`).join('');
  $('#imResultNote').innerHTML = `Training times are from my machine for this retrain (my notebook run took 2.1 s and 408 s). On the compressed (8-bit embedding) weights this page uses, the LSTM scores ${pct(q.accuracy, 2)} on the full test set and agrees with the uncompressed network on ${pct(q.label_agreement_with_float, 2)} of reviews.`;
}

// ---------------------------------------------------------------- boot
function wire() {
  $('#imExamples').innerHTML = EXAMPLES.map((e, i) => `<button type="button" class="im-chip" data-i="${i}">${e.label}</button>`).join('');
  $('#imExamples').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-i]'); if (!b) return;
    $('#imText').value = EXAMPLES[+b.dataset.i].text; analyse();
  });
  let timer;
  $('#imText').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(analyse, 140); });
  $('#imExplain .seg').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-m]'); if (!b) return;
    state.explain = b.dataset.m;
    for (const x of $('#imExplain .seg').children) x.classList.toggle('on', x === b);
    explain();
  });
}

async function boot() {
  try {
    const [meta, stop, lin] = await Promise.all([getJSON('meta.json'), getJSON('stopwords.json'), getJSON('linear.json')]);
    state.meta = meta; state.stop = new Set(stop); state.linear = new Linear(lin);
    renderStats(); renderModels(); renderResults(); renderNotes(); wire();
    $('#imStatus').textContent = 'Naive Bayes and Logistic Regression are ready. Loading the LSTM (2.4 MB)\u2026';
    if ($('#imText').value) analyse();
    const [lm, buf] = await Promise.all([getJSON('lstm.json'), fetch(`data/lstm.bin?v=${DATA_V}`).then((r) => { if (!r.ok) throw new Error('lstm.bin ' + r.status); return r.arrayBuffer(); })]);
    state.lstm = new Lstm(lm, buf);
    $('#imStatus').textContent = 'All three models are running locally in your browser. Nothing you type is sent anywhere.';
    if (state.text) analyse();
  } catch (e) {
    console.error(e);
    $('#imStatus').textContent = 'Could not load the models: ' + e.message;
    $('#imStatus').classList.add('bad');
  }
}
boot();

// read-only debug hook for automated checks
if (location.search.includes('debug')) window.__im = { state, analyse };
