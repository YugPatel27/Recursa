(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var mode = 'build', output = '', busy = false;

  function setStatus(message, isError, isBusy) {
    $('status').textContent = message || '';
    $('status').className = 'status-message ' + (isError ? 'error' : (isBusy ? 'muted loading' : 'muted'));
  }
  function setMode(next) {
    mode = next;
    document.querySelectorAll('[data-mode]').forEach(function (button) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-mode') === mode));
    });
    var review = mode === 'review';
    $('prompt-label').textContent = review ? 'What should I focus on?' : 'What are you building?';
    $('prompt').placeholder = review ? 'Describe the project or any specific concerns. Or leave this blank for a general review.' :
      'Describe a feature or project. Include the language or framework if you know it.';
    $('prompt-hint').textContent = review ? 'Optional. Add context about the project or ask about a specific concern.' :
      'A sentence or two is plenty. You can refine the result together.';
    $('build-context').hidden = review;
    $('review-code').hidden = !review;
    $('go-label').textContent = review ? 'Review my code' : 'Build with me';
    setStatus('');
  }
  function post(body) {
    var headers = { 'content-type': 'application/json' }, key = $('key').value.trim();
    if (key) headers['x-access-key'] = key;
    return fetch('/api/code', { method: 'POST', headers: headers, body: JSON.stringify(body) }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (result) {
        if (!response.ok) throw new Error(result.error || 'Request failed (' + response.status + ')');
        return result;
      });
    });
  }
  function submit() {
    if (busy) return;
    var requestedMode = mode, prompt = $('prompt').value.trim(), code = mode === 'review' ? $('code').value : $('context').value;
    if (!prompt && mode === 'build') { setStatus('Describe what you want to build.', true); return; }
    if (mode === 'review' && !code.trim()) { setStatus('Paste the code you want reviewed.', true); return; }
    busy = true; $('go').disabled = true; $('reset').disabled = true;
    document.querySelectorAll('[data-mode]').forEach(function (button) { button.disabled = true; });
    $('result').hidden = true;
    setStatus(requestedMode === 'review' ? 'Reviewing your code with the configured free model…' : 'Working on your project with the configured free model…', false, true);
    post({ mode: requestedMode, prompt: prompt, code: code }).then(function (result) {
      output = result.output;
      $('result-title').textContent = requestedMode === 'review' ? 'Code review' : 'Build plan and code';
      $('model').textContent = result.model;
      $('output').innerHTML = window.RecursaMD.render(output);
      $('result').hidden = false; setStatus('');
    }).catch(function (error) {
      setStatus(error.message, true);
    }).then(function () {
      busy = false; $('go').disabled = false; $('reset').disabled = false;
      document.querySelectorAll('[data-mode]').forEach(function (button) { button.disabled = false; });
    });
  }

  document.querySelectorAll('[data-mode]').forEach(function (button) {
    button.addEventListener('click', function () { setMode(button.getAttribute('data-mode')); });
  });
  $('go').addEventListener('click', submit);
  $('reset').addEventListener('click', function () {
    $('prompt').value = ''; $('context').value = ''; $('code').value = ''; output = '';
    $('result').hidden = true; setStatus('');
  });
  $('copy').addEventListener('click', function () {
    if (output && navigator.clipboard) navigator.clipboard.writeText(output).then(
      function () { setStatus('Copied response.'); }, function () { setStatus('Could not copy the response.', true); });
  });
})();
