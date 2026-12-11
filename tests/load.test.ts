import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { handleResearch, handleClarify, resetRateLimits } from '../src/handlers';
import { createServer } from '../src/server';
import { MockSearch } from '../src/mock';
import { defaultContract } from '../src/contract';
import { fixedNow, multiTopicCorpus, noSleep } from './fixtures';
import { Deps, Source } from '../src/types';

const ENV = { RATE_LIMIT_PER_MIN: '0' };
const deps = (extra: Partial<Deps> = {}): Deps => ({ llm: null, providers: [new MockSearch(multiTopicCorpus())], now: fixedNow, sleep: noSleep, ...extra });
const body = (q: string) => JSON.stringify({ contract: { ...defaultContract(q), sources: ['mock'] } });
const post = (b: string, headers: Record<string, string> = {}) => new Request('http://x/api/research', { method: 'POST', headers, body: b });
const pct = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];

test('LOAD: 300 concurrent in-process research requests all succeed, fast, and stay consistent', async () => {
  const topics = ['widget framework', 'raft consensus', 'cache latency', 'python packaging', 'vector database'];
  const lat: number[] = [];
  const results = await Promise.all(Array.from({ length: 300 }, async (_, i) => {
    const t0 = performance.now(); const q = topics[i % topics.length];
    const res = await handleResearch(post(body(q)), ENV, deps()); lat.push(performance.now() - t0);
    return { q, status: res.status, j: await res.json() as any };
  }));
  assert.ok(results.every(r => r.status === 200), 'every request must succeed');
  assert.ok(results.every(r => r.j.verification.ok), 'every report must verify');
  const byQ = new Map<string, Set<string>>(); for (const r of results) (byQ.get(r.q) ?? byQ.set(r.q, new Set()).get(r.q)!).add(r.j.output);
  for (const [q, outs] of byQ) assert.equal(outs.size, 1, `concurrency changed the answer for "${q}"`);
  assert.equal(new Set([...byQ.values()].map(s => [...s][0])).size, topics.length, 'different questions must not collapse to one answer');
  console.log(`    in-process: n=300 p50=${pct(lat, .5).toFixed(0)}ms p95=${pct(lat, .95).toFixed(0)}ms p99=${pct(lat, .99).toFixed(0)}ms max=${Math.max(...lat).toFixed(0)}ms`);
  assert.ok(pct(lat, .95) < 5000, `p95 too slow: ${pct(lat, .95)}ms`);
});

test('LOAD: memory stays bounded across 400 sequential runs (no leak)', async () => {
  for (let i = 0; i < 40; i++) await (await handleResearch(post(body('vector database')), ENV, deps())).json();   // warm-up
  global.gc?.(); const before = process.memoryUsage().heapUsed;
  for (let i = 0; i < 400; i++) await (await handleResearch(post(body('vector database')), ENV, deps())).json();
  global.gc?.(); const grew = (process.memoryUsage().heapUsed - before) / 1e6;
  console.log(`    heap growth over 400 runs: ${grew.toFixed(1)} MB`);
  assert.ok(grew < 80, `heap grew ${grew.toFixed(0)} MB`);
});

test('LOAD: a failing provider degrades its own run only (breakers are per-run, not global)', async () => {
  const dead = { name: 'mock', search: async (): Promise<Source[]> => { throw new Error('down'); } };
  const mixed = await Promise.all(Array.from({ length: 40 }, (_, i) =>
    handleResearch(post(body('widget framework')), ENV, i % 2 ? deps({ providers: [dead] }) : deps()).then(r => r.json() as Promise<any>)));
  mixed.forEach((j, i) => i % 2 ? assert.equal(j.findings.length, 0) : assert.ok(j.findings.length > 0, `healthy run ${i} was affected`));
  mixed.forEach(j => assert.equal(typeof j.output, 'string'));
});

test('LOAD: slow providers (60 ms) × 50 concurrent runs finish within a sane time', async () => {
  const slow = () => { const m = new MockSearch(multiTopicCorpus()); return { name: 'mock', search: async (q: string, n: number) => { await new Promise(r => setTimeout(r, 60)); return m.search(q, n); } }; };
  const t0 = performance.now();
  const rs = await Promise.all(Array.from({ length: 50 }, () => handleResearch(post(body('cache latency')), ENV, deps({ providers: [slow()] }))));
  const ms = performance.now() - t0; console.log(`    50 concurrent slow-provider runs: ${ms.toFixed(0)}ms total`);
  assert.ok(rs.every(r => r.status === 200)); assert.ok(ms < 20000);
});

test('ABUSE: rate limiter returns 429 + Retry-After after the limit, per client', async () => {
  resetRateLimits(); const env = { RATE_LIMIT_PER_MIN: '5' };
  const hit = (ip: string) => handleResearch(post(body('vector database'), { 'x-forwarded-for': ip }), env, deps());
  const codes: number[] = []; for (let i = 0; i < 8; i++) codes.push((await hit('1.1.1.1')).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429, 429]);
  const blocked = await hit('1.1.1.1'); assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  assert.equal((await hit('2.2.2.2')).status, 200, 'another client must not be affected');
  resetRateLimits();
});

test('ABUSE: oversized, malformed and wrongly-typed bodies are rejected cleanly (never a 500)', async () => {
  resetRateLimits();
  const r = (b: string, h: Record<string, string> = {}) => handleResearch(post(b, h), ENV, deps());
  assert.equal((await r('x'.repeat(25_000))).status, 413);
  assert.equal((await r('{}', { 'content-length': '99999999' })).status, 413);
  for (const bad of ['not json', '[]', 'null', '{"contract":5}', '{"contract":{"goal":"x"}}', `{"contract":${JSON.stringify({ ...defaultContract('x'), goal: 'g'.repeat(400) })}}`])
    assert.equal((await r(bad)).status, 400, bad.slice(0, 40));
  const c = (b: unknown) => handleClarify(new Request('http://x/api/clarify', { method: 'POST', body: JSON.stringify(b) }), ENV);
  for (const bad of [[], null, 5, { partial: 'x' }, { partial: { format: { $gt: '' } }, answers: { format: ['a'] } }, { answers: { __proto__: 1, constructor: 'x' } }])
    assert.ok([200, 400].includes((await c(bad)).status), JSON.stringify(bad));
  const evil: any = await (await c({ question: 'x', partial: { goal: 'x', format: 'pdf', limits: { maxDepth: 99999 }, weights: { relevance: 9 }, confirmed: true } })).json();
  assert.equal(evil.complete, false); assert.ok(evil.questions.some((q: any) => q.id === 'format'), 'forged draft fields must be dropped and re-asked');
});

test('HTTP LOAD: real server, 200 requests @ concurrency 25, plus health & static assets', async () => {
  const server = createServer(ENV, deps()); await new Promise<void>(r => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; const lat: number[] = []; let ok = 0, fail = 0;
  const one = async (i: number) => {
    const t0 = performance.now();
    try { const res = await fetch(`${base}/api/research`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body(['widget framework', 'raft consensus'][i % 2]) });
      const j: any = await res.json(); if (res.status === 200 && j.verification.ok) ok++; else fail++; } catch { fail++; }
    lat.push(performance.now() - t0);
  };
  let next = 0; await Promise.all(Array.from({ length: 25 }, async () => { while (next < 200) await one(next++); }));
  const t0 = performance.now(); const hs = await Promise.all(Array.from({ length: 50 }, () => fetch(`${base}/api/health`).then(r => r.status))); const hms = performance.now() - t0;
  const asset = await fetch(`${base}/app.js`);
  server.close();
  console.log(`    http: ok=${ok} fail=${fail} p50=${pct(lat, .5).toFixed(0)}ms p95=${pct(lat, .95).toFixed(0)}ms | 50× health in ${hms.toFixed(0)}ms`);
  assert.equal(fail, 0); assert.equal(ok, 200); assert.ok(hs.every(s => s === 200)); assert.equal(asset.status, 200);
  assert.ok(pct(lat, .95) < 5000);
});

test('CODE HTTP LOAD/CRASH: concurrent builds survive provider exceptions and server stays responsive', async () => {
  const codeLLM = { name: 'load-test-model', async complete(prompt: string) {
    if (prompt.includes('FORCE_PROVIDER_FAILURE')) throw new Error('simulated model failure');
    return '## Suggested change\n\n```ts\nexport const ready = true;\n```';
  } };
  const server = createServer(ENV, deps(), codeLLM);
  await new Promise<void>(resolve => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (prompt: string) => fetch(`${base}/api/code`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'build', prompt }),
  });
  try {
    const responses = await Promise.all(Array.from({ length: 100 }, (_, i) => send(`Build feature ${i}`)));
    assert.ok(responses.every(response => response.status === 200), 'all concurrent build requests should succeed');
    await Promise.all(responses.map(response => response.arrayBuffer()));
    const failed = await send('FORCE_PROVIDER_FAILURE');
    assert.equal(failed.status, 502, 'provider exceptions should become an API error, not crash the server');
    assert.equal((await fetch(`${base}/api/health`)).status, 200, 'server should remain responsive after provider failure');
    assert.equal((await send('Build after failure')).status, 200, 'later build requests should still succeed');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
