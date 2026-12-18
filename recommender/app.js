/* Course-recommender demo page: learner lookup, course browser, how-it-works. */
(function () {
  'use strict';

  const { esc, fmt } = RecCore;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];

  const state = { k: 10, learner: null, courseIdx: null, firstLoadDone: false, token: 0 };
  const courseUI = { q: '', school: '', sort: 'pop' };
  const TABS = ['learners', 'courses', 'how'];

  const el = {
    form: $('#learnerForm'), input: $('#learnerInput'), sample: $('#sampleIds'),
    result: $('#learnerResult'), random: $('#randomBtn'), kSeg: $('#kSeg'),
    courseInput: $('#courseInput'), schoolSel: $('#schoolSelect'), sortSel: $('#sortSelect'),
    courseCount: $('#courseCount'), courseList: $('#courseList'), courseDetail: $('#courseDetail'),
  };

  // ---------------------------------------------------------------- routing
  // The URL hash is the single source of truth:  #learner=U_123&k=10   #course=12   #courses   #how
  function parseHash() {
    const h = location.hash.replace(/^#/, '');
    if (h.includes('=')) {
      const p = new URLSearchParams(h);
      if (p.has('learner')) return { tab: 'learners', learner: p.get('learner'), k: parseInt(p.get('k'), 10) || null };
      if (p.has('course')) return { tab: 'courses', course: parseInt(p.get('course'), 10) };
    }
    return { tab: TABS.includes(h) ? h : 'learners' };
  }

  function go(hash) {
    if (location.hash === hash) route(); else location.hash = hash;
  }

  function showTab(name) {
    TABS.forEach((t) => {
      const on = t === name;
      $('#tab-' + t).hidden = !on;
      $('#tabbtn-' + t).setAttribute('aria-selected', String(on));
    });
  }

  async function route() {
    const r = parseHash();
    showTab(r.tab);
    try { await RecCore.init('data/'); } catch (e) { showFatal(e); return; }

    if (r.tab === 'learners') {
      if ([5, 10, 20].includes(r.k)) setK(r.k, false);
      if (r.learner) {
        const wanted = RecCore.normalizeId(r.learner);
        if (!state.learner || state.learner.id !== wanted) await loadLearner(() => RecCore.learner(r.learner), r.learner);
      } else if (!state.learner && !state.firstLoadDone) {
        state.firstLoadDone = true;
        await loadLearner(() => RecCore.randomLearner());
      }
    } else if (r.tab === 'courses') {
      renderCourseList();
      if (Number.isInteger(r.course) && RecCore.course(r.course)) selectCourse(r.course);
      else if (state.courseIdx == null) renderCourseDetail();
    }
  }

  function showFatal(e) {
    const msg = '<div class="rec-empty"><strong>Couldn&rsquo;t load the demo data.</strong><br>' + esc(e.message) +
      '<br>If you opened this file directly from disk, serve the site over HTTP (the data is loaded with <code>fetch</code>).</div>';
    el.result.innerHTML = msg;
  }

  // ---------------------------------------------------------------- learners
  function setK(k, rerender) {
    state.k = k;
    $$('#kSeg button').forEach((b) => b.classList.toggle('on', Number(b.dataset.k) === k));
    if (rerender !== false && state.learner) renderLearner();
  }

  function skeleton() {
    const rows = Array.from({ length: 6 }, () => '<li class="rec-item sk"><span class="rec-rank">&nbsp;</span><div class="rec-item-main"><div class="sk-line"></div><div class="sk-line short"></div></div></li>').join('');
    return '<div class="rec-card"><ol class="rec-list">' + rows + '</ol></div>';
  }

  // The results render below the form, so on a normal-height window a click can look like nothing happened.
  // Scroll them into view when they are off-screen (smoothly, unless the user prefers reduced motion).
  function reveal() {
    const top = el.result.getBoundingClientRect().top;
    if (top >= 0 && top < window.innerHeight * 0.6) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.result.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }

  async function loadLearner(fetcher, askedFor) {
    const token = ++state.token;
    el.result.innerHTML = skeleton();
    try {
      const l = await fetcher();
      if (token !== state.token) return;                 // a newer request superseded this one
      if (!l) {
        state.learner = null;
        el.result.innerHTML = '<div class="rec-empty"><strong>No learner &ldquo;' + esc(askedFor || '') + '&rdquo; found.</strong><br>' +
          'IDs look like <code>U_10000168</code>. Try the <em>Random learner</em> button, or pick one from the suggestions in the box.</div>';
        return;
      }
      state.learner = l;
      el.input.value = l.id;
      history.replaceState(null, '', '#learner=' + l.id + '&k=' + state.k);
      renderLearner();
    } catch (e) {
      if (token === state.token) showFatal(e);
    }
  }

  function courseRow(c, extra) {
    return '<button type="button" class="rec-link" data-course="' + c.i + '">' + esc(c.name) + '</button>' +
      '<div class="rec-item-meta">' + RecCore.tagsHtml(c) +
      (c.school ? '<span class="pill pill-school">' + esc(c.school) + '</span>' : '') + (extra || '') + '</div>';
  }

  function renderLearner() {
    const l = state.learner;
    if (!l) return;
    const k = state.k;
    const meta = RecCore.meta();
    const shown = l.recs.slice(0, k);
    const hasHist = !!(l.history && l.history.length);

    let outcome = '';
    if (l.heldout) {
      const h = l.heldout;
      outcome = l.hitRank > 0
        ? '<div class="rec-outcome hit"><span class="rec-outcome-badge">Hit</span><div><strong>The model predicted their next course.</strong> ' +
          'Their actual next enrolment, <em>' + esc(h.name) + '</em>, is #' + l.hitRank + ' in the model&rsquo;s list' +
          (l.hitRank > k ? ' (outside the Top ' + k + ' shown &mdash; switch to Top 20 to see it)' : '') + '.</div></div>'
        : '<div class="rec-outcome miss"><span class="rec-outcome-badge">Miss</span><div><strong>Not in the top 20 this time.</strong> ' +
          'Their actual next enrolment was <em>' + esc(h.name) + '</em>. Exact next-course prediction is hard with ' + fmt(meta.n_courses) +
          ' courses to choose from &mdash; what matters is how often the model gets it right across all learners.</div></div>';
    }

    const items = shown.map((r) => {
      const actual = l.heldout && r.course.i === l.heldout.i;
      const pct = Math.max(6, Math.round((r.score / l.maxScore) * 100));
      return '<li class="rec-item' + (actual ? ' is-actual' : '') + '">' +
        '<span class="rec-rank">' + r.rank + '</span>' +
        '<div class="rec-item-main">' + courseRow(r.course, actual ? '<span class="pill pill-hit">Actual next course</span>' : '') +
        '<div class="rec-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></div></div>' +
        '<span class="rec-score" title="Model relevance score">' + r.score.toFixed(2) + '</span></li>';
    }).join('');

    let hist = '';
    if (hasHist) {
      const rows = l.history.map((c, i) =>
        '<li><span class="rec-hist-n">' + (i + 1) + '</span><div>' + courseRow(c) + '</div></li>').join('');
      hist = '<div class="rec-card"><h3>Took before <small>oldest &rarr; newest</small></h3>' +
        '<ol class="rec-hist">' + rows + '</ol>' +
        (l.history.length >= 25 ? '<p class="rec-fine">Showing their 25 most recent enrolments.</p>' : '') + '</div>';
    }

    el.result.innerHTML =
      '<div class="rec-who"><div><span class="rec-who-label">Learner</span> <code>' + esc(l.id) + '</code></div>' +
      '<button type="button" class="rec-copy" id="copyLink">Copy link</button></div>' + outcome +
      '<div class="rec-grid' + (hasHist ? ' two' : '') + '">' + hist +
      '<div class="rec-card"><h3>Recommended next <small>Top ' + k + ' of 20</small></h3><ol class="rec-list">' + items + '</ol></div></div>';
  }

  // ---------------------------------------------------------------- courses
  function renderCourseList() {
    const list = RecCore.searchCourses(courseUI.q, courseUI);
    const total = RecCore.meta().n_courses;
    el.courseCount.textContent = list.length === total ? total + ' courses' : list.length + ' of ' + total + ' courses';
    el.courseList.innerHTML = list.length ? list.map((c) =>
      '<li><button type="button" class="rec-course-row' + (c.i === state.courseIdx ? ' sel' : '') + '" data-course="' + c.i + '">' +
      '<span class="rc-name">' + esc(c.name) + '</span>' +
      '<span class="rc-meta">' + esc(c.school) + ' &middot; recommended to ' + fmt(c.n) + '</span></button></li>').join('')
      : '<li class="rec-empty">No courses match &ldquo;' + esc(courseUI.q) + '&rdquo;.</li>';
  }

  function selectCourse(i) {
    state.courseIdx = i;
    $$('.rec-course-row', el.courseList).forEach((b) => b.classList.toggle('sel', Number(b.dataset.course) === i));
    renderCourseDetail();
    if (window.matchMedia('(max-width: 860px)').matches) el.courseDetail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function chip(label, attr, sub) {
    return '<button type="button" class="chip" ' + attr + '>' + label + (sub ? '<small>' + sub + '</small>' : '') + '</button>';
  }

  function renderCourseDetail() {
    if (state.courseIdx == null) {
      el.courseDetail.innerHTML = '<div class="rec-empty">Select a course to see how often it is recommended, what it is recommended alongside, and which learners it ranks highest for.</div>';
      return;
    }
    const c = RecCore.course(state.courseIdx);
    const meta = RecCore.meta();
    const share = ((c.n / meta.n_users) * 100);
    const related = c.rel.map((j) => { const r = RecCore.course(j); return chip(esc(r.name), 'data-course="' + j + '"'); }).join('');
    const top = c.top.map(([u, s]) => chip(esc(u), 'data-learner="' + esc(u) + '"', 'score ' + s.toFixed(1))).join('');
    el.courseDetail.innerHTML =
      '<h2>' + esc(c.name) + '</h2>' +
      '<div class="rec-item-meta">' + RecCore.tagsHtml(c) + (c.school ? '<span class="pill pill-school">' + esc(c.school) + '</span>' : '') + '</div>' +
      '<dl class="rec-facts"><div><dt>In the top&#8209;20 of</dt><dd>' + fmt(c.n) + ' learners <small>(' + (share >= 10 ? share.toFixed(0) : share.toFixed(1)) + '% of all)</small></dd></div>' +
      '<div><dt>Course ID</dt><dd><code>' + esc(c.id) + '</code></dd></div></dl>' +
      (related ? '<h3>Often recommended alongside</h3><div class="chip-row">' + related + '</div>' : '') +
      (top ? '<h3>Learners it ranks highest for</h3><div class="chip-row">' + top + '</div>' +
        '<p class="rec-fine">Click a learner ID to see their full list.</p>' : '');
  }

  // ---------------------------------------------------------------- one-time setup
  function setupStatic() {
    RecCore.init('data/').then(() => {
      const meta = RecCore.meta();
      $('#statUsers').textContent = fmt(meta.n_users);
      $('#statCourses').textContent = fmt(meta.n_courses);
      el.sample.innerHTML = RecCore.sampleIds().slice(0, 60).map((u) => '<option value="' + esc(u) + '"></option>').join('');

      const top = RecCore.schools();
      el.schoolSel.innerHTML = '<option value="">All schools (' + top.length + ')</option>' +
        top.map(([s, n]) => '<option value="' + esc(s) + '">' + esc(s) + ' (' + n + ')</option>').join('');

      if (meta.pop) {
        const c = RecCore.course(meta.pop.i);
        $('#popNote').innerHTML = 'The most-recommended course (&ldquo;' + esc(c.name) + '&rdquo;) is in ' +
          Math.round(meta.pop.in_lists * 100) + '% of lists, yet it is the #1 pick for only ' +
          Math.round(meta.pop.at_rank1 * 100) + '% of learners &mdash; the top spot is spread across ' +
          fmt(meta.pop.distinct_rank1) + ' different courses.';
      }
    }).catch(showFatal);
  }

  function bind() {
    $$('.rec-tab').forEach((b) => b.addEventListener('click', () => go('#' + b.dataset.tab)));
    window.addEventListener('hashchange', route);

    el.form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const raw = el.input.value.trim();
      if (!raw) {
        state.token++;
        el.result.innerHTML = '<div class="rec-empty">Enter a learner ID such as <code>U_10000168</code>, or press <em>Random learner</em>.</div>';
        reveal();
        return;
      }
      try { await RecCore.init('data/'); } catch (err) { showFatal(err); return; }
      const pending = loadLearner(() => RecCore.learner(raw), raw);   // always reloads, even for the learner already on screen
      reveal();                                                        // bring the results into view, since they render below the buttons
      await pending;
      reveal();
    });
    el.random.addEventListener('click', async () => {
      try { await RecCore.init('data/'); } catch (err) { showFatal(err); return; }
      const pending = loadLearner(() => RecCore.randomLearner());
      reveal();
      await pending;
      reveal();
    });
    el.kSeg.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-k]');
      if (!b) return;
      setK(Number(b.dataset.k));
      if (state.learner) history.replaceState(null, '', '#learner=' + state.learner.id + '&k=' + state.k);
    });

    // course/learner links anywhere on the page
    document.addEventListener('click', (e) => {
      const c = e.target.closest('[data-course]');
      if (c) { go('#course=' + c.dataset.course); return; }
      const u = e.target.closest('[data-learner]');
      if (u) { go('#learner=' + encodeURIComponent(u.dataset.learner) + '&k=' + state.k); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
      if (e.target.id === 'copyLink') {
        const btn = e.target;
        (navigator.clipboard ? navigator.clipboard.writeText(location.href) : Promise.reject())
          .then(() => { btn.textContent = 'Copied'; }, () => { btn.textContent = 'Copy failed'; })
          .finally(() => setTimeout(() => { btn.textContent = 'Copy link'; }, 1600));
      }
    });

    el.courseInput.addEventListener('input', () => { courseUI.q = el.courseInput.value; renderCourseList(); });
    el.schoolSel.addEventListener('change', () => { courseUI.school = el.schoolSel.value; renderCourseList(); });
    el.sortSel.addEventListener('change', () => { courseUI.sort = el.sortSel.value; renderCourseList(); });
  }

  setupStatic();
  bind();
  route();
})();
