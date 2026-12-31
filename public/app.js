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
    var workflows = {
      build: {
        label: 'What are you building?',
        placeholder: 'Describe a feature or project. Include the language or framework if you know it.',
        hint: 'A sentence or two is plenty. You can refine the result together.',
        contextLabel: 'Project context',
        contextPlaceholder: 'Paste relevant files, code, or an error message so suggestions fit your project.',
        codeLabel: '', codePlaceholder: '', button: 'Build with me', result: 'Build plan and code',
        busy: 'Working on your project with the configured free model…',
      },
      debug: {
        label: 'What went wrong?',
        placeholder: 'Describe what you expected, what happened instead, and any exact error message.',
        hint: 'Steps to reproduce and the exact error help the assistant find the root cause.',
        contextLabel: 'Code, logs, or project context',
        contextPlaceholder: 'Paste the relevant code, stack trace, or configuration.',
        codeLabel: '', codePlaceholder: '', button: 'Debug with me', result: 'Debugging guide',
        busy: 'Investigating the issue with the configured free model…',
      },
      test: {
        label: 'What should be tested?',
        placeholder: 'Describe the behavior, edge case, or bug you want tests to cover.',
        hint: 'Include expected behavior. Add your existing test framework or conventions as context.',
        contextLabel: 'Code or test context',
        contextPlaceholder: 'Paste the implementation or an existing test to follow its conventions.',
        codeLabel: '', codePlaceholder: '', button: 'Write tests',
        result: 'Test plan and code', busy: 'Designing focused tests with the configured free model…',
      },
      explain: {
        label: 'What should I focus on? (optional)',
        placeholder: 'For example: explain the data flow, this error, or the tricky parts.',
        hint: 'Leave this blank for a clear overview of how the code works.',
        contextLabel: '', contextPlaceholder: '', codeLabel: 'Code to explain',
        codePlaceholder: 'Paste the function, file, or snippet you want explained.',
        button: 'Explain this code', result: 'Code explanation',
        busy: 'Preparing a clear explanation with the configured free model…',
      },
      review: {
        label: 'What should I focus on? (optional)',
        placeholder: 'Describe the project or any specific concerns. Or leave this blank for a general review.',
        hint: 'Add context about the project or ask about a specific concern.',
        contextLabel: '', contextPlaceholder: '', codeLabel: 'Code to review',
        codePlaceholder: 'Paste a function, file, or diff. Remove secrets and private data first.',
        button: 'Review my code', result: 'Code review',
        busy: 'Reviewing your code with the configured free model…',
      },
    };
    var workflow = workflows[mode];
    var requiresCode = mode === 'review' || mode === 'explain';
    $('prompt-label').textContent = workflow.label;
    $('prompt').placeholder = workflow.placeholder;
    $('prompt-hint').textContent = workflow.hint;
    $('build-context').hidden = requiresCode;
    $('review-code').hidden = !requiresCode;
    if (!requiresCode) {
      $('build-context').querySelector('label').textContent = workflow.contextLabel;
      $('context').placeholder = workflow.contextPlaceholder;
    } else {
      $('review-code').querySelector('label').textContent = workflow.codeLabel;
      $('code').placeholder = workflow.codePlaceholder;
    }
    $('go-label').textContent = workflow.button;
    $('result').dataset.title = workflow.result;
    $('status').dataset.busy = workflow.busy;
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
    var requestedMode = mode, prompt = $('prompt').value.trim();
    var requiresCode = mode === 'review' || mode === 'explain';
    var code = requiresCode ? $('code').value : $('context').value;
    if (!prompt && (mode === 'build' || mode === 'debug' || mode === 'test')) {
      setStatus(mode === 'build' ? 'Describe what you want to build.' :
        mode === 'debug' ? 'Describe the problem you want to debug.' : 'Describe what you want to test.', true);
      return;
    }
    if (requiresCode && !code.trim()) {
      setStatus(mode === 'review' ? 'Paste the code you want reviewed.' : 'Paste the code you want explained.', true);
      return;
    }
    busy = true; $('go').disabled = true; $('reset').disabled = true;
    document.querySelectorAll('[data-mode]').forEach(function (button) { button.disabled = true; });
    $('result').hidden = true;
    setStatus($('status').dataset.busy, false, true);
    post({ mode: requestedMode, prompt: prompt, code: code }).then(function (result) {
      output = result.output;
      $('result-title').textContent = $('result').dataset.title;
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
