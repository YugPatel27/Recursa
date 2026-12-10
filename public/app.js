(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var partial = {}, lastContract = null, lastResult = null, seenUrls = [], busy = false;
  var WEIGHT_NAMES = ['relevance', 'authority', 'freshness', 'agreement', 'uniqueness'];

  function el(tag, props) {
    var e = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) { if (k === 'class') e.className = props[k]; else if (k === 'text') e.textContent = props[k]; else e.setAttribute(k, props[k]); });
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) e.append(arguments[i]);
    return e;
  }
  function status(msg, isErr) { var s = $('status'); s.textContent = msg || ''; s.className = isErr ? 'error' : 'muted'; }
  function setBusy(b) { busy = b; ['go', 'submit', 'different'].forEach(function (id) { if ($(id)) $(id).disabled = b; }); }

  function post(url, body) {
    var h = { 'content-type': 'application/json' }, k = $('key').value.trim(); if (k) h['x-access-key'] = k;
    return fetch(url, { method: 'POST', headers: h, body: JSON.stringify(body) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error(j.error || 'HTTP ' + r.status); e.details = j.details; throw e; }
        return j;
      });
    });
  }
  function explain(e) { return e.message + (e.details && e.details.length ? ': ' + e.details.join('; ') : ''); }

  // ---------- interview ----------
  function weightsFromInputs(root) {
    var vals = WEIGHT_NAMES.map(function (n) { var i = root.querySelector('[data-w="' + n + '"]'); return i && i.value !== '' ? Number(i.value) : NaN; });
    var sum = vals.reduce(function (a, b) { return a + b; }, 0);
    var okNums = vals.every(function (v) { return isFinite(v) && v >= 0; });
    var pct = Math.abs(sum - 100) <= 1;
    return { vals: vals, sum: sum, ok: okNums && (Math.abs(sum - 1) <= 0.01 || pct) };
  }
  function formulaControl(q) {
    var wrap = el('div', { class: 'formula', 'data-id': 'formula' });
    var sel = el('select', { 'data-role': 'profile' });
    q.options.concat(['custom']).forEach(function (o) { sel.append(el('option', { value: o, text: o === 'custom' ? 'custom weights…' : o })); });
    var custom = el('div', { class: 'custom', 'data-role': 'custom' }); custom.hidden = true;
    WEIGHT_NAMES.forEach(function (n) { custom.append(el('label', { text: n }, el('input', { type: 'number', step: '0.05', min: '0', 'data-w': n, value: '0.2' }))); });
    var sum = el('output', { 'data-role': 'sum', class: 'muted' });
    sel.addEventListener('change', function () { custom.hidden = sel.value !== 'custom'; validateForm(); });
    custom.addEventListener('input', validateForm);
    wrap.append(sel, custom, sum);
    return wrap;
  }
  function questionNode(q) {
    var box = el('div', { class: 'question', 'data-qid': q.id });
    box.append(el('label', { text: q.text }));
    var ctl;
    if (q.id === 'formula') ctl = formulaControl(q);
    else if (q.options) { ctl = el('select', { 'data-id': q.id }); q.options.forEach(function (o) { ctl.append(el('option', { value: o, text: o })); }); }
    else { ctl = el('input', { type: 'text', 'data-id': q.id, maxlength: '300' }); }
    box.append(ctl);
    return box;
  }
  function validateForm() {
    var submit = $('submit'); if (!submit) return;
    var f = document.querySelector('.formula'), good = true;
    if (f) {
      var sel = f.querySelector('[data-role=profile]'), out = f.querySelector('[data-role=sum]');
      if (sel.value === 'custom') {
        var w = weightsFromInputs(f.querySelector('[data-role=custom]'));
        out.textContent = 'Sum = ' + (isFinite(w.sum) ? +w.sum.toFixed(3) : '?') + (w.ok ? ' ✓' : ' ✗ weights must be ≥ 0 and add up to 1 (or 100)');
        out.className = w.ok ? 'muted' : 'error';
        good = w.ok;
      } else out.textContent = '';
    }
    if (!busy) submit.disabled = !good;
  }
  function collect() {
    var answers = {};
    document.querySelectorAll('.question').forEach(function (box) {
      var id = box.getAttribute('data-qid');
      if (id === 'formula') {
        var sel = box.querySelector('[data-role=profile]');
        answers.formula = sel.value === 'custom' ? weightsFromInputs(box.querySelector('[data-role=custom]')).vals.join(',') : sel.value;
      } else { var c = box.querySelector('[data-id]'); answers[id] = c ? c.value : ''; }
    });
    return answers;
  }
  function renderInterview(res) {
    partial = res.partial; var box = $('interview'); box.replaceChildren(); $('results').hidden = true;
    if (res.rejected && res.rejected.length) {
      var ul = el('ul', { class: 'errors', id: 'errors' });
      res.rejected.forEach(function (id) { ul.append(el('li', { text: id + ': ' + ((res.reasons && res.reasons[id]) || 'invalid answer') })); });
      box.append(ul);
    }
    var card = el('div', { class: 'card', id: 'questions' });
    res.questions.forEach(function (q) { card.append(questionNode(q)); });
    var submit = el('button', { id: 'submit', type: 'button', text: 'Submit answers' });
    submit.addEventListener('click', onSubmit);
    card.append(el('div', { class: 'row' }, submit)); box.append(card); validateForm();
  }
  function onSubmit() {
    if (busy) return; setBusy(true); status('Checking your answers…');
    post('/api/clarify', { partial: partial, answers: collect() }).then(function (r) {
      setBusy(false); status('');
      if (r.complete) { lastContract = r.contract; seenUrls = []; run(); } else renderInterview(r);
    }).catch(function (e) { setBusy(false); status(explain(e), true); validateForm(); });
  }

  // ---------- research ----------
  function run() {
    $('interview').replaceChildren(); $('results').hidden = true; setBusy(true);
    status(seenUrls.length ? 'Looking for sources you haven’t seen yet… (up to ~30 s)' : 'Researching… this can take up to ~30 seconds.');
    post('/api/research', { contract: lastContract, exclude: seenUrls }).then(function (r) {
      setBusy(false); status(''); lastResult = r;
      r.findings.forEach(function (f) { if (seenUrls.indexOf(f.url) < 0) seenUrls.push(f.url); });
      renderResult(r);
    }).catch(function (e) { setBusy(false); status('Research failed: ' + explain(e), true); });
  }
  function renderResult(r) {
    $('results').hidden = false;
    var v = r.verification, errs = v.checks.filter(function (c) { return !c.pass && c.severity === 'error'; }).length;
    var badge = $('badge'); badge.textContent = v.ok ? 'verified ✓' : 'verification failed ✗ (' + errs + ')'; badge.className = 'badge ' + (v.ok ? 'ok' : 'bad');
    $('meta').textContent = 'Depth ' + r.stats.depth + ' · ' + r.stats.searches + ' searches · ' + r.stats.seconds.toFixed(1) + 's · stopped: ' + r.stats.stopReason + ' · ' + r.formula;

    var rep = document.querySelector('[data-panel=report]'); rep.replaceChildren();
    if (r.format === 'json') rep.append(el('pre', { text: r.output })); else rep.innerHTML = window.RecursaMD.render(r.output);

    var src = document.querySelector('[data-panel=sources]'); src.replaceChildren();
    if (!r.findings.length) src.append(el('p', { text: seenUrls.length > 0 && lastResult && lastResult.findings.length === 0 ? 'No new sources found.' : 'No sources found.' }));
    else {
      var t = el('table'), hr = el('tr');
      ['#', 'Source', 'Provider', 'Date', 'Score', 'Rel', 'Auth', 'Fresh', 'Agree', 'Uniq'].forEach(function (h) { hr.append(el('th', { text: h })); });
      t.append(el('thead', {}, hr)); var tb = el('tbody');
      r.findings.forEach(function (f, i) {
        var tr = el('tr'), s = f.signals || {};
        var a = el('a', { href: f.url, target: '_blank', rel: 'noopener noreferrer nofollow', text: f.title });
        var m = el('meter', { min: '0', max: '1', value: String(f.score) });
        [String(i + 1), a, f.provider, f.date ? f.date.slice(0, 10) : '—', m].forEach(function (c) { tr.append(el('td', {}, typeof c === 'string' ? document.createTextNode(c) : c)); });
        ['relevance', 'authority', 'freshness', 'agreement', 'uniqueness'].forEach(function (k) { tr.append(el('td', { text: s[k] == null ? '—' : s[k].toFixed(2) })); });
        tb.append(tr);
      });
      t.append(tb); src.append(t);
    }
    var ver = document.querySelector('[data-panel=verification]'); ver.replaceChildren();
    var vu = el('ul');
    v.checks.forEach(function (c) {
      var cls = c.pass ? 'check-ok' : (c.severity === 'warn' ? 'check-warn' : 'check-bad');
      vu.append(el('li', { class: cls, text: (c.pass ? '✓ ' : (c.severity === 'warn' ? '⚠ ' : '✗ ')) + c.name + (c.pass ? '' : ': ' + c.detail) }));
    });
    ver.append(vu);
    var ev = document.querySelector('[data-panel=events]'); ev.replaceChildren();
    if (!r.events.length) ev.append(el('p', { text: 'No events.' }));
    else { var eu = el('ul'); r.events.forEach(function (e) { eu.append(el('li', { text: '[' + e.kind + '] ' + e.detail })); }); ev.append(eu); }
    selectTab('report');
  }
  function selectTab(name) {
    document.querySelectorAll('.tabs [data-tab]').forEach(function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === name)); });
    document.querySelectorAll('.panel').forEach(function (p) { p.hidden = p.getAttribute('data-panel') !== name; });
  }

  // ---------- startup: show mode (offline demo vs live) ----------
  fetch('/api/health').then(function (r) { return r.json(); }).then(function (h) {
    if (h.mode === 'offline') {
      var m = $('mode'); m.textContent = 'Offline demo mode: no internet is used. The built-in corpus only covers vector databases and RAG. Run “npm run dev” for any topic.'; m.hidden = false;
      if (!$('q').value) $('q').value = 'vector databases for RAG';
    }
    if (h.ok === false) status('Server is misconfigured (check your LLM settings in .env).', true);
  }).catch(function () { /* health is optional */ });

  // ---------- wiring ----------
  document.querySelectorAll('.tabs [data-tab]').forEach(function (b) { b.addEventListener('click', function () { selectTab(b.getAttribute('data-tab')); }); });
  $('go').addEventListener('click', function () {
    var q = $('q').value.trim();
    if (q.length < 3) { status('Please enter at least 3 characters.', true); return; }
    setBusy(true); status('');
    post('/api/clarify', { question: q, partial: {} }).then(function (r) { setBusy(false); renderInterview(r); })
      .catch(function (e) { setBusy(false); status(explain(e), true); });
  });
  $('q').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('go').click(); });
  $('reset').addEventListener('click', function () { partial = {}; lastContract = null; lastResult = null; seenUrls = []; $('q').value = ''; $('interview').replaceChildren(); $('results').hidden = true; status(''); });
  $('different').addEventListener('click', function () { if (lastContract && !busy) run(); });
  $('copy').addEventListener('click', function () {
    if (lastResult && navigator.clipboard) navigator.clipboard.writeText(lastResult.output).then(function () { status('Copied.'); }, function () { status('Copy failed.', true); });
  });
  $('download').addEventListener('click', function () {
    if (!lastResult) return;
    var ext = lastResult.format === 'json' ? 'json' : 'md';
    var a = el('a', { href: URL.createObjectURL(new Blob([lastResult.output], { type: 'text/plain' })), download: 'research.' + ext });
    document.body.append(a); a.click(); a.remove();
  });
})();
