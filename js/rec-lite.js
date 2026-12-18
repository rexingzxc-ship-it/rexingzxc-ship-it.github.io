/* "Try it live" widget inside the portfolio's FYP card. Loads nothing until it scrolls into view. */
(function () {
  'use strict';

  const root = document.getElementById('recLite');
  if (!root || !window.RecCore) return;

  const { esc } = RecCore;
  const form = root.querySelector('.rec-lite-form');
  const input = form.querySelector('input');
  const randomBtn = root.querySelector('[data-rl="random"]');
  const out = root.querySelector('.rec-lite-out');
  const BASE = 'recommender/data/';
  const SHOW = 5;
  let token = 0;
  let started = false;

  const skeleton = () => '<ol class="rec-list">' + Array.from({ length: SHOW }, () =>
    '<li class="rec-item sk"><span class="rec-rank">&nbsp;</span><div class="rec-item-main"><div class="sk-line"></div><div class="sk-line short"></div></div></li>').join('') + '</ol>';

  function render(l) {
    const top = l.recs.slice(0, SHOW);
    const hist = l.history && l.history.length
      ? '<div class="project-hist"><b>Recently took:</b> ' + l.history.slice(-3).map((c) => esc(c.name)).join(' &middot; ') + '</div>' : '';

    let verdict = '';
    if (l.heldout) {
      verdict = l.hitRank > 0
        ? '<div class="project-hist"><b>Actual next course:</b> ' + esc(l.heldout.name) + ' &mdash; <span style="color:#4ade80">predicted, #' + l.hitRank + ' in the model&rsquo;s top 20</span></div>'
        : '<div class="project-hist"><b>Actual next course:</b> ' + esc(l.heldout.name) + ' &mdash; not in the top 20 this time</div>';
    }

    const maxScore = l.maxScore || 1;
    const items = top.map((r) => {
      const actual = l.heldout && r.course.i === l.heldout.i;
      const pct = Math.max(6, Math.round((r.score / maxScore) * 100));
      return '<li class="rec-item' + (actual ? ' is-actual' : '') + '"><span class="rec-rank">' + r.rank + '</span>' +
        '<div class="rec-item-main"><a class="rec-link" href="recommender/#course=' + r.course.i + '">' + esc(r.course.name) + '</a>' +
        '<div class="rec-item-meta">' + RecCore.tagsHtml(r.course) +
        (r.course.school ? '<span class="pill pill-school">' + esc(r.course.school) + '</span>' : '') +
        (actual ? '<span class="pill pill-hit">Actual next course</span>' : '') + '</div>' +
        '<div class="rec-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></div></div>' +
        '<span class="rec-score">' + r.score.toFixed(2) + '</span></li>';
    }).join('');

    out.innerHTML =
      '<div class="rec-lite-who"><span>Top ' + SHOW + ' for learner <code>' + esc(l.id) + '</code></span></div>' + hist + verdict +
      '<ol class="rec-list">' + items + '</ol>' +
      '<div class="rec-lite-foot"><a href="recommender/#learner=' + encodeURIComponent(l.id) + '&k=10">Open the full demo &rarr;</a>' +
      '<span>Precomputed output of the hybrid model</span></div>';
  }

  async function run(fetcher, askedFor) {
    started = true;
    const mine = ++token;
    out.innerHTML = skeleton();
    try {
      await RecCore.init(BASE);
      const l = await fetcher();
      if (mine !== token) return;
      if (!l) {
        out.innerHTML = '<div class="rec-empty">No learner &ldquo;' + esc(askedFor || '') + '&rdquo;. IDs look like <code>U_10000168</code> &mdash; or just press <em>Random learner</em>.</div>';
        return;
      }
      input.value = l.id;
      render(l);
    } catch (e) {
      if (mine === token) out.innerHTML = '<div class="rec-empty">Couldn&rsquo;t load the demo data right now. <a href="recommender/">Try the full demo page</a>.</div>';
    }
  }

  randomBtn.addEventListener('click', () => run(() => RecCore.randomLearner()));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (v) run(() => RecCore.learner(v), v);
    else { token++; out.innerHTML = '<div class="rec-empty">Enter a learner ID such as <code>U_10000168</code>, or press <em>Random learner</em>.</div>'; }
  });

  // first demo appears as the card scrolls into view
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !started) {
        io.disconnect();
        run(() => RecCore.randomLearner());
      }
    }, { rootMargin: '200px' });
    io.observe(root);
  } else {
    out.innerHTML = '<div class="rec-empty">Press <em>Random learner</em> to see recommendations.</div>';
  }
})();
