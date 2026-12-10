import { test } from 'node:test';
import assert from 'node:assert/strict';
import { research } from '../src/agent';
import { defaultContract, checkCompliance } from '../src/contract';
import { DEMO_CORPUS, MockSearch, ScriptedLLM } from '../src/mock';
import { Contract, Deps, SearchProvider, Source } from '../src/types';

const sleep = async () => {};
const doc = (title: string, snippet: string, slug: string, date = '2025-06-01'): Source =>
  ({ title, snippet, url: `https://example.org/${slug}`, provider: 'mock', date });
const mockContract = (over: Partial<Contract> = {}): Contract => ({ ...defaultContract('widgets'), sources: ['mock'], ...over });

const CORPUS = [
  doc('Widget basics', 'Widget basics explained simply.', 'w1'),
  doc('Widget history', 'A short history of the widget.', 'w2'),
  doc('Gadget calibration guide', 'How to run gadget calibration step by step.', 'g1'),
  doc('Gadget calibration errors', 'Common gadget calibration mistakes to avoid.', 'g2'),
];

test('recursion: LLM-detected gap triggers a deeper level that finds new sources, then stops at max depth', async () => {
  const llm = new ScriptedLLM(p =>
    p.includes('[TASK:plan]') ? '{"subQuestions":["widget basics"]}' :
    p.includes('[TASK:gaps]') ? (p.includes('Current depth: 0') ? '{"gaps":["gadget calibration"]}' : '{"gaps":[]}') :
    p.includes('[TASK:conflicts]') ? '{"conflicts":[]}' : 'Widgets are simple [1] and gadgets need calibration [2].');
  const c = mockContract({ limits: { maxDepth: 1, maxSeconds: 20, maxSearches: 10 } });
  const r = await research('widgets', c, { llm, providers: [new MockSearch(CORPUS)], sleep });
  assert.equal(r.stats.depth, 1);
  assert.equal(r.stats.stopReason, 'depth');
  assert.ok(r.findings.some(f => f.url.endsWith('/g1')), 'deeper level should add gadget docs');
  assert.ok(r.events.some(e => e.kind === 'recurse'));
  assert.deepEqual(checkCompliance(r.output, c), []);
});

test('works with NO llm at all (free extractive mode) and respects the output contract', async () => {
  const r = await research('vector databases for RAG', mockContract({ goal: 'vector databases for RAG' }), { llm: null, providers: [new MockSearch(DEMO_CORPUS)], sleep });
  assert.ok(r.findings.length >= 3);
  assert.match(r.output, /^## Summary/m);
  assert.match(r.output, /\[1\]/);
});

test('every format x citation style is contract-compliant', async () => {
  for (const format of ['markdown', 'table', 'bullets', 'json'] as const)
    for (const citations of ['inline', 'footnotes'] as const) {
      const c = mockContract({ goal: 'vector databases', format, citations, length: 'short' });
      const r = await research('vector databases', c, { llm: null, providers: [new MockSearch(DEMO_CORPUS)], sleep });
      assert.deepEqual(checkCompliance(r.output, c), [], `${format}/${citations}`);
    }
});

test('length setting caps how many sources are reported', async () => {
  const c = mockContract({ format: 'json', length: 'short' });
  const r = await research('vector databases', c, { llm: null, providers: [new MockSearch(DEMO_CORPUS)], sleep });
  assert.ok(JSON.parse(r.output).sources.length <= 5);
});

test('self-healing: a provider that always fails never crashes the run; breaker opens', async () => {
  let calls = 0;
  const dead: SearchProvider = { name: 'mock', search: async () => { calls++; throw new Error('boom'); } };
  const r = await research('widgets', mockContract(), { llm: null, providers: [dead], sleep });
  const kinds = r.events.map(e => e.kind);
  assert.ok(kinds.includes('retry') && kinds.includes('provider_failed') && kinds.includes('circuit_open'));
  assert.ok(calls <= 9, `breaker should cap calls, got ${calls}`);
  assert.ok(kinds.includes('no_results'));
  assert.equal(typeof r.output, 'string');
});

test('self-healing: empty results trigger a query rewrite that recovers', async () => {
  const inner = new MockSearch(CORPUS);
  const picky: SearchProvider = { name: 'mock', search: (q, n) => (q.includes('site:') ? Promise.resolve([]) : inner.search(q, n)) };
  const r = await research('widget basics site:example.org', mockContract(), { llm: null, providers: [picky], sleep });
  assert.ok(r.events.some(e => e.kind === 'query_rewrite'));
  assert.ok(r.findings.length > 0);
});

test('self-healing: garbage LLM output falls back to heuristics and uncited summaries are dropped', async () => {
  const llm = new ScriptedLLM(() => 'total garbage, no json, no citations');
  const r = await research('widgets', mockContract(), { llm, providers: [new MockSearch(CORPUS)], sleep });
  const kinds = r.events.map(e => e.kind);
  assert.ok(kinds.includes('json_repair') && kinds.includes('plan_fallback') && kinds.includes('summary_dropped'));
  assert.ok(!r.output.includes('garbage'));
  assert.ok(r.findings.length > 0);
});

test('LLM summary with out-of-range citations is rejected', async () => {
  const llm = new ScriptedLLM(p => (p.includes('[TASK:synthesize]') ? 'Claim [99].' : p.includes('[TASK:plan]') ? '{"subQuestions":["widget basics"]}' : '{"gaps":[],"conflicts":[]}'));
  const r = await research('widgets', mockContract(), { llm, providers: [new MockSearch(CORPUS)], sleep });
  assert.ok(r.events.some(e => e.kind === 'summary_dropped'));
  assert.ok(!r.output.includes('[99]'));
});

test('budget: wall-clock limit stops the run but still returns a report', async () => {
  let t = 0;
  const r = await research('widgets', mockContract({ limits: { maxDepth: 3, maxSeconds: 1, maxSearches: 10 } }),
    { llm: null, providers: [new MockSearch(CORPUS)], sleep, now: () => (t += 5000) });
  assert.equal(r.stats.stopReason, 'time');
  assert.equal(typeof r.output, 'string');
});

test('budget: search cap is enforced', async () => {
  const p = new MockSearch(CORPUS);
  const r = await research('widgets', mockContract({ limits: { maxDepth: 3, maxSeconds: 20, maxSearches: 2 } }), { llm: null, providers: [p], sleep });
  assert.ok(p.calls.length <= 2);
  assert.equal(r.stats.stopReason, 'searches');
});

test('source filter: only providers named in the contract are used', async () => {
  const used: string[] = [];
  const mk = (name: string): SearchProvider => ({ name, search: async () => { used.push(name); return []; } });
  await research('x', mockContract({ sources: ['wikipedia'] }), { llm: null, providers: [mk('wikipedia'), mk('arxiv')], sleep });
  assert.ok(used.length && used.every(n => n === 'wikipedia'));
});

test('recency: sources older than the contract allows are excluded', async () => {
  const old = [doc('Old widget doc', 'widget widget', 'old', '2010-01-01'), doc('New widget doc', 'widget widget', 'new', new Date().toISOString())];
  const r = await research('widget', mockContract({ recencyYears: 2 }), { llm: null, providers: [new MockSearch(old)], sleep });
  assert.deepEqual(r.findings.map(f => f.url), ['https://example.org/new']);
});

test('conflicts: shown, resolved by rule, and the interactive "ask" hook is used', async () => {
  const corpus = [doc('Widget speed claim A', 'Widgets are fast.', 'a', '2020-01-01'), doc('Widget speed claim B', 'Widgets are slow.', 'b', '2025-01-01')];
  const llm = new ScriptedLLM(p => p.includes('[TASK:conflicts]') ? '{"conflicts":[{"topic":"widget speed","a":1,"b":2,"note":"fast vs slow"}]}' :
    p.includes('[TASK:plan]') ? '{"subQuestions":["widget speed"]}' : '{"gaps":[]}');
  const asked: string[] = [];
  const deps: Deps = { llm, providers: [new MockSearch(corpus)], sleep, ask: async q => { asked.push(q.id); return 'prefer_newest'; } };
  const r = await research('widget speed', mockContract({ onConflict: 'ask' }), deps);
  assert.deepEqual(asked, ['conflict']);
  assert.equal(r.conflicts.length, 1);
  assert.ok(r.conflicts[0].preferred);
  assert.match(r.output, /widget speed/);
  const r2 = await research('widget speed', mockContract({ onConflict: 'show_both' }), { ...deps, ask: undefined });
  assert.equal(r2.conflicts[0].preferred, undefined);
});
