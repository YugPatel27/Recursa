import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/server';
import { MockSearch } from '../src/mock';
import { fixedNow, multiTopicCorpus, noSleep } from './fixtures';
import { Source } from '../src/types';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const MD = require('../public/md.js') as { render(s: string): string };

test('markdown renderer: escapes HTML, only links http(s), keeps underscores in URLs intact', () => {
  const html = MD.render('# T <img src=x onerror=alert(1)>\n\n- [ok](https://a.example/Some_Path_x) and [bad](javascript:alert(1)) <script>1</script> **b**\n\n| # | A |\n|---|---|\n| 1 | <b>x</b> |');
  assert.doesNotMatch(html, /<img|<script|<b>|javascript:\w*\)?"/i);
  assert.match(html, /<a href="https:\/\/a\.example\/Some_Path_x" target="_blank" rel="noopener noreferrer nofollow">ok<\/a>/);
  assert.match(html, /<strong>b<\/strong>/); assert.match(html, /<table>.*<th>#<\/th>.*<td>1<\/td>/s); assert.match(html, /&lt;script&gt;/);
});

const hostile: Source[] = [{ title: '<img src=x onerror="window.__pwned=1"> raft consensus', snippet: 'raft consensus <script>window.__pwned=1</script>', url: 'https://evil.example.com/x', provider: 'mock', date: '2025-12-01' }];

async function boot(corpus = [...hostile, ...multiTopicCorpus()], env: Record<string, string> = {}) {
  const server = createServer({ RATE_LIMIT_PER_MIN: '0', ...env }, { llm: null, providers: [new MockSearch(corpus)], now: fixedNow, sleep: noSleep });
  await new Promise<void>(r => server.listen(0, r)); const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dom = await JSDOM.fromURL(base + '/', { runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(w: any) { w.fetch = (u: any, o: any) => fetch(new URL(String(u), base), o); } });
  const w = dom.window as any, d = w.document as Document;
  const waitFor = async <T,>(fn: () => T | null | undefined | false, what: string, ms = 8000): Promise<T> => {
    const t0 = Date.now(); for (;;) { const v = fn(); if (v) return v as T; if (Date.now() - t0 > ms) throw new Error('timeout waiting for ' + what + '\n' + d.body.textContent!.slice(0, 400)); await new Promise(r => setTimeout(r, 25)); }
  };
  await waitFor(() => d.getElementById('app-ready') || (typeof w.RecursaMD !== 'undefined' && d.getElementById('go')), 'scripts');
  await new Promise(r => setTimeout(r, 100));
  const click = (el: Element | null) => (el as HTMLElement).dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  const setSel = (sel: HTMLSelectElement, v: string) => { sel.value = v; sel.dispatchEvent(new w.Event('change', { bubbles: true })); };
  const qids = () => [...d.querySelectorAll('.question')].map(b => b.getAttribute('data-qid')).join();
  const resultsShown = () => !d.getElementById('results')!.hidden;
  /** Fills the visible questions (first option unless overridden), submits, and waits for the next set of questions or the result. */
  async function turn(over: Record<string, (box: Element) => void> = {}) {
    await waitFor(() => d.querySelector('.question'), 'questions'); const before = qids();
    d.querySelectorAll('.question').forEach(box => {
      const id = box.getAttribute('data-qid')!; if (over[id]) return over[id](box);
      const sel = box.querySelector('select') as HTMLSelectElement | null; if (sel && id !== 'formula') setSel(sel, sel.options[0].value);
    });
    click(d.getElementById('submit'));
    await waitFor(() => resultsShown() || (qids() !== '' && qids() !== before), 'next turn');
  }
  async function interview(over: Record<string, (box: Element) => void> = {}) { for (let i = 0; i < 8 && !resultsShown(); i++) await turn(over); }
  const run = async (q: string, over = {}) => { (d.getElementById('q') as HTMLInputElement).value = q; click(d.getElementById('go')); await interview(over); await waitFor(() => !d.getElementById('results')!.hidden, 'results'); };
  return { server, dom, w, d, waitFor, click, setSel, run, interview, turn, close: () => { dom.window.close(); server.close(); } };
}

test('FRONTEND E2E: ask → answer the interview (custom formula) → cited, VERIFIED report → sources/verification/events tabs', async () => {
  const t = await boot();
  try {
    await t.run('raft consensus', { formula: (box: Element) => {
      t.setSel(box.querySelector('[data-role=profile]') as HTMLSelectElement, 'custom');
      [40, 30, 20, 10, 0].forEach((v, i) => { (box.querySelectorAll('[data-w]')[i] as HTMLInputElement).value = String(v); });
      box.querySelector('[data-role=custom]')!.dispatchEvent(new t.w.Event('input', { bubbles: true }));
    } });
    const d = t.d;
    assert.match(d.getElementById('badge')!.textContent!, /verified/); assert.ok(d.getElementById('badge')!.classList.contains('ok'));
    assert.match(d.getElementById('meta')!.textContent!, /0\.4·relevance \+ 0\.3·authority/);
    const report = d.querySelector('[data-panel=report]')!; assert.match(report.innerHTML, /<h3>Summary<\/h3>/); assert.ok(report.querySelectorAll('a').length >= 3);
    t.click(d.querySelector('[data-tab=sources]')); assert.equal((d.querySelector('[data-panel=sources]') as HTMLElement).hidden, false);
    assert.ok(d.querySelectorAll('[data-panel=sources] tbody tr').length >= 3);
    t.click(d.querySelector('[data-tab=verification]')); assert.match(d.querySelector('[data-panel=verification]')!.textContent!, /✓ contract_compliance/);
    assert.doesNotMatch(d.querySelector('[data-panel=verification]')!.textContent!, /✗/);
    t.click(d.querySelector('[data-tab=events]')); assert.match(d.querySelector('[data-panel=events]')!.textContent!, /level_done/);
  } finally { t.close(); }
});

test('FRONTEND: invalid custom weights are blocked in the UI with a live sum, and fixed weights re-enable Submit', async () => {
  const t = await boot(); const d = t.d;
  try {
    (d.getElementById('q') as HTMLInputElement).value = 'vector database'; t.click(d.getElementById('go'));
    for (let i = 0; i < 5 && !d.querySelector('.formula'); i++) await t.turn();
    const f = await t.waitFor(() => d.querySelector('.formula'), 'formula question');
    assert.match(d.querySelector('[data-qid=formula] label')!.textContent!, /add up to 1/);
    t.setSel(f.querySelector('[data-role=profile]') as HTMLSelectElement, 'custom');
    const set = (vals: number[]) => { vals.forEach((v, i) => { (f.querySelectorAll('[data-w]')[i] as HTMLInputElement).value = String(v); }); f.querySelector('[data-role=custom]')!.dispatchEvent(new t.w.Event('input', { bubbles: true })); };
    set([0.5, 0.5, 0.5, 0.5, 0.5]);
    assert.equal((d.getElementById('submit') as HTMLButtonElement).disabled, true); assert.match(f.querySelector('[data-role=sum]')!.textContent!, /Sum = 2\.5 ✗/);
    set([0.4, 0.3, 0.2, 0.1, 0]);
    assert.equal((d.getElementById('submit') as HTMLButtonElement).disabled, false); assert.match(f.querySelector('[data-role=sum]')!.textContent!, /Sum = 1 ✓/);
  } finally { t.close(); }
});

test('FRONTEND: untrusted source text can never execute (XSS)', async () => {
  const t = await boot();
  try {
    await t.run('raft consensus');
    for (const tab of ['report', 'sources', 'verification', 'events']) { t.click(t.d.querySelector(`[data-tab=${tab}]`)); }
    assert.equal(t.w.__pwned, undefined, 'injected script executed'); assert.equal(t.d.querySelectorAll('img, script[src*=evil], [onerror]').length, 0);
    assert.ok(t.d.body.innerHTML.includes('&lt;img') || !t.d.body.innerHTML.includes('onerror'), 'markup must be inert text');
  } finally { t.close(); }
});

test('FRONTEND: "Find different sources" returns NEW sources every click, never repeats, then says so when exhausted', async () => {
  const t = await boot(multiTopicCorpus());
  try {
    await t.run('widget framework', { length: (box: Element) => t.setSel(box.querySelector('select') as HTMLSelectElement, 'short') });
    const urls = () => [...t.d.querySelectorAll('[data-panel=sources] tbody a')].map(a => a.getAttribute('href')!);
    const rounds = [urls()]; assert.ok(rounds[0].length >= 3);
    for (let i = 0; i < 3; i++) {
      t.click(t.d.getElementById('different')); await new Promise(r => setTimeout(r, 40));
      await t.waitFor(() => !(t.d.getElementById('different') as HTMLButtonElement).disabled && t.d.getElementById('status')!.textContent === '', 'rerun');
      rounds.push(urls()); if (!rounds[rounds.length - 1].length) break;
    }
    const flat = rounds.flat(); assert.equal(new Set(flat).size, flat.length, 'a source was shown twice across re-runs');
    assert.ok(rounds[1].length > 0, 'second click should still find something new');
    assert.ok(rounds.some(r => r.length === 0), 'eventually: no new sources');
    assert.match(t.d.querySelector('[data-panel=sources]')!.textContent!, /No new sources|No sources/);
  } finally { t.close(); }
});

test('FRONTEND: server-side rejection reasons are shown to the user and the question is asked again', async () => {
  const t = await boot();
  try {
    const orig = t.w.fetch;   // simulate a tampered/invalid answer reaching the API
    t.w.fetch = (u: any, o: any) => { if (String(u).endsWith('/api/clarify') && o?.body) { const b = JSON.parse(o.body); if (b.answers?.format) { b.answers.format = 'banana'; o = { ...o, body: JSON.stringify(b) }; } } return orig(u, o); };
    (t.d.getElementById('q') as HTMLInputElement).value = 'vector database'; t.click(t.d.getElementById('go'));
    await t.turn();
    await t.waitFor(() => t.d.getElementById('errors'), 'error list');
    assert.match(t.d.getElementById('errors')!.textContent!, /format: choose one of: markdown, table, bullets, json/);
    assert.ok([...t.d.querySelectorAll('.question')].some(b => b.getAttribute('data-qid') === 'format'), 'format must be asked again');
  } finally { t.close(); }
});

test('FRONTEND: offline mode shows an explanatory banner and pre-fills a question the demo corpus can answer', async () => {
  const t = await boot(multiTopicCorpus(), { RECURSA_MODE: 'offline' });
  try {
    await t.waitFor(() => !(t.d.getElementById('mode') as HTMLElement).hidden, 'offline banner');
    assert.match(t.d.getElementById('mode')!.textContent!, /Offline demo mode/); assert.equal((t.d.getElementById('q') as HTMLInputElement).value, 'vector databases for RAG');
  } finally { t.close(); }
  const live = await boot();
  try { await new Promise(r => setTimeout(r, 300)); assert.equal((live.d.getElementById('mode') as HTMLElement).hidden, true, 'no banner in live mode'); } finally { live.close(); }
});
