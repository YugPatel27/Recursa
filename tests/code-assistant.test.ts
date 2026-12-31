import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codePrompt, validateCodeRequest } from '../src/code-assistant';
import { handleCode } from '../src/handlers';
import { makeCodeLLM, makeLLM } from '../src/llm';

const request = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api/code', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });

test('build and review prompts match their different jobs', () => {
  const build = codePrompt('build', 'Add login', 'src/app.ts');
  assert.match(build, /complete code for new or changed files/);
  assert.match(build, /src\/app\.ts/);
  const review = codePrompt('review', 'Check this', 'const x = 1;');
  assert.match(review, /ordered by severity/);
  assert.match(review, /const x = 1/);
  assert.match(codePrompt('debug', 'The route returns 500', 'app.get("/items", handler);'), /root cause/);
  assert.match(codePrompt('test', 'Cover empty input', 'function parse(input) {}'), /focused tests/);
  assert.match(codePrompt('explain', '', 'const answer = 42;'), /Explain this code clearly/);
});

test('code request validation rejects missing text, missing review code, and oversized inputs', () => {
  assert.equal(validateCodeRequest({ mode: 'build', prompt: ' ' }).ok, false);
  assert.equal(validateCodeRequest({ mode: 'debug', prompt: ' ' }).ok, false);
  assert.equal(validateCodeRequest({ mode: 'test', prompt: ' ' }).ok, false);
  assert.match(validateCodeRequest({ mode: 'review', prompt: '', code: '' }).ok ? '' :
    (validateCodeRequest({ mode: 'review', prompt: '', code: '' }) as { error: string }).error, /paste code/);
  assert.match(validateCodeRequest({ mode: 'explain', prompt: '', code: '' }).ok ? '' :
    (validateCodeRequest({ mode: 'explain', prompt: '', code: '' }) as { error: string }).error, /paste code to explain/);
  assert.deepEqual(validateCodeRequest({ mode: 'explain', prompt: '', code: 'const answer = 42;' }), {
    ok: true, mode: 'explain', prompt: '', code: 'const answer = 42;',
  });
  assert.equal(validateCodeRequest({ mode: 'build', prompt: 'x'.repeat(8001) }).ok, false);
  assert.equal(validateCodeRequest({ mode: 'review', prompt: '', code: 'x'.repeat(10001) }).ok, false);
});

test('only local Ollama or explicitly free-tagged OpenRouter models are configured', () => {
  assert.match(makeCodeLLM({})!.name, /ollama:qwen2\.5-coder:7b/);
  assert.equal(makeCodeLLM({ CODE_LLM_PROVIDER: 'none' }), null);
  assert.throws(() => makeCodeLLM({ CODE_LLM_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'test', CODE_OPENROUTER_MODEL: 'vendor/paid-model' }), /ending in :free/);
  assert.throws(() => makeLLM({ LLM_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'test', LLM_MODEL: 'vendor/paid-model' }), /ending in :free/);
});

test('OpenRouter calls use the fixed free-only endpoint and configured free model', async () => {
  let calledUrl = '';
  let calledModel = '';
  const llm = makeCodeLLM({
    CODE_LLM_PROVIDER: 'openrouter',
    OPENROUTER_API_KEY: 'placeholder',
    CODE_OPENROUTER_MODEL: 'vendor/model:free',
  }, async (input, init) => {
    calledUrl = String(input);
    calledModel = JSON.parse(String(init?.body)).model;
    return Response.json({ choices: [{ message: { content: 'Generated output' } }] });
  })!;
  assert.equal(await llm.complete('Build something'), 'Generated output');
  assert.equal(calledUrl, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(calledModel, 'vendor/model:free');
});

test('code endpoint validates requests, requires configuration, and surfaces model results', async () => {
  assert.equal((await handleCode(request({ mode: 'bad', prompt: 'Build' }), { CODE_LLM_PROVIDER: 'none' })).status, 400);
  assert.equal((await handleCode(request({ mode: 'build', prompt: 'Build' }), { CODE_LLM_PROVIDER: 'none' })).status, 503);
  assert.equal((await handleCode(request({ mode: 'build', prompt: 'Build' }), { ACCESS_KEY: 'key' })).status, 401);
  const result = await handleCode(request({ mode: 'build', prompt: 'Build a button' }), {}, {
    name: 'test-model', complete: async prompt => prompt.includes('Build a button') ? 'Use a button element.' : '',
  });
  assert.equal(result.status, 200);
  const json = await result.json() as { mode: string; model: string; output: string };
  assert.deepEqual(json, { mode: 'build', model: 'test-model', output: 'Use a button element.' });
  const debug = await handleCode(request({ mode: 'debug', prompt: 'Fix a broken route' }), {}, {
    name: 'test-model', complete: async prompt => prompt.includes('careful debugging partner') ? 'Check the route handler.' : '',
  });
  assert.equal(debug.status, 200);
  assert.equal((await debug.json() as { mode: string }).mode, 'debug');
});

test('code endpoint gives actionable setup guidance when Ollama is unavailable', async () => {
  const unavailable = {
    name: 'ollama:qwen2.5-coder:7b',
    complete: async () => { throw new TypeError('fetch failed'); },
  };
  const response = await handleCode(request({ mode: 'build', prompt: 'Add a route' }), {}, unavailable);
  assert.equal(response.status, 503);
  const { error } = await response.json() as { error: string };
  assert.match(error, /Ollama server is running/);
  assert.match(error, /ollama pull qwen2\.5-coder:7b/);
});
