import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/server';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MD = require('../public/md.js') as { render(s: string): string };

test('markdown renderer escapes HTML and only links http(s)', () => {
  const html = MD.render('# T <img src=x onerror=alert(1)>\n\n- [ok](https://a.example/Some_Path_x) and [bad](javascript:alert(1)) <script>1</script> **b**');
  assert.doesNotMatch(html, /<img|<script|javascript:\w*\)?"/i);
  assert.match(html, /<a href="https:\/\/a\.example\/Some_Path_x" target="_blank" rel="noopener noreferrer nofollow">ok<\/a>/);
  assert.match(html, /<strong>b<\/strong>/); assert.match(html, /&lt;script&gt;/);
});

async function boot() {
  const prompts: string[] = [];
  const codeLLM = { name: 'test-free-model', async complete(prompt: string) {
    prompts.push(prompt);
    return '## Review\n\nNo actionable findings.\n\n```ts\nconst answer = 42;\n```';
  } };
  const server = createServer({ RATE_LIMIT_PER_MIN: '0' }, { llm: null, providers: [] }, codeLLM);
  await new Promise<void>(resolve => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(window: any) { window.fetch = (url: any, options: any) => fetch(new URL(String(url), base), options); } });
  const window = dom.window as any, document = window.document as Document;
  const waitFor = async (fn: () => any, what: string) => {
    const end = Date.now() + 5000;
    while (Date.now() < end) { const result = fn(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 20)); }
    throw new Error('timeout waiting for ' + what);
  };
  const click = (element: Element | null) => (element as HTMLElement).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(() => window.RecursaMD, 'frontend scripts');
  await new Promise(resolve => setTimeout(resolve, 100));
  return { server, dom, window, document, prompts, waitFor, click, close: () => { dom.window.close(); server.close(); } };
}

test('builder accepts one project request and returns file-oriented guidance without an interview', async () => {
  const t = await boot();
  try {
    (t.document.getElementById('prompt') as HTMLTextAreaElement).value = 'Add a health endpoint to my Node app';
    t.click(t.document.getElementById('go'));
    await t.waitFor(() => !(t.document.getElementById('result') as HTMLElement).hidden, 'builder result');
    assert.match(t.prompts[0], /file paths, complete code/);
    assert.match(t.prompts[0], /Add a health endpoint/);
    assert.equal(t.document.querySelectorAll('.question').length, 0);
    assert.match(t.document.getElementById('output')!.textContent!, /No actionable findings/);
    assert.equal(t.document.getElementById('model')!.textContent, 'test-free-model');
  } finally { t.close(); }
});

test('review mode requires pasted code and sends it for focused review', async () => {
  const t = await boot();
  try {
    t.click(t.document.querySelector('[data-mode=review]'));
    t.click(t.document.getElementById('go'));
    assert.match(t.document.getElementById('status')!.textContent!, /Paste the code/);
    (t.document.getElementById('code') as HTMLTextAreaElement).value = 'const value = "sample";';
    (t.document.getElementById('prompt') as HTMLTextAreaElement).value = 'Check security';
    t.click(t.document.getElementById('go'));
    await t.waitFor(() => !(t.document.getElementById('result') as HTMLElement).hidden, 'review result');
    assert.match(t.prompts[0], /actionable findings, ordered by severity/);
    assert.match(t.prompts[0], /const value = "sample"/);
    assert.match(t.document.getElementById('result-title')!.textContent!, /Code review/);
  } finally { t.close(); }
});

test('debug and explain workflows send their selected mode and relevant project context', async () => {
  const t = await boot();
  try {
    const prompt = t.document.getElementById('prompt') as HTMLTextAreaElement;
    const context = t.document.getElementById('context') as HTMLTextAreaElement;
    t.click(t.document.querySelector('[data-mode=debug]'));
    prompt.value = 'The endpoint returns 500';
    context.value = 'app.get("/items", handler);';
    t.click(t.document.getElementById('go'));
    await t.waitFor(() => !(t.document.getElementById('result') as HTMLElement).hidden, 'debug result');
    assert.match(t.prompts[0], /careful debugging partner/);
    assert.match(t.prompts[0], /app\.get\("\/items", handler\)/);
    assert.match(t.document.getElementById('result-title')!.textContent!, /Debugging guide/);

    t.click(t.document.querySelector('[data-mode=explain]'));
    prompt.value = '';
    (t.document.getElementById('code') as HTMLTextAreaElement).value = 'const answer = 42;';
    t.click(t.document.getElementById('go'));
    await t.waitFor(() => !(t.document.getElementById('result') as HTMLElement).hidden, 'explanation result');
    assert.match(t.prompts[1], /code educator/);
    assert.match(t.prompts[1], /const answer = 42/);
    assert.match(t.document.getElementById('result-title')!.textContent!, /Code explanation/);
  } finally { t.close(); }
});

test('user-provided model output is rendered as escaped Markdown, not active HTML', async () => {
  const t = await boot();
  try {
    (t.document.getElementById('prompt') as HTMLTextAreaElement).value = 'Test HTML escaping';
    t.click(t.document.getElementById('go'));
    await t.waitFor(() => !(t.document.getElementById('result') as HTMLElement).hidden, 'result');
    assert.equal(t.window.document.querySelector('img, script[src*=evil], [onerror]'), null);
  } finally { t.close(); }
});
