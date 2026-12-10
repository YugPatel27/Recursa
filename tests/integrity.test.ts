import { test } from 'node:test';
import assert from 'node:assert/strict';
import { research, cleanSource } from '../src/agent';
import { MockSearch } from '../src/mock';
import { checkCompliance, FORMATS, LENGTHS, CITATIONS, WEIGHT_KEYS, CONFLICT_RULES } from '../src/contract';
import { verifyReport } from '../src/verify';
import { freshness } from '../src/evaluator';
import { Report, Source } from '../src/types';
import { TOPICS, fixedNow, mockContract, multiTopicCorpus, noSleep } from './fixtures';

function prng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const HOSTILE: Source[] = [
  { title: '[click](javascript:alert(1))', snippet: 'widget framework <script>alert(1)</script> | pipe', url: 'https://evil.example.com/a', provider: 'mock', date: '2025-12-01' },
  { title: 'widget framework\nnewline\ttitle', snippet: 'x'.repeat(5000) + ' widget framework', url: 'https://evil.example.com/b', provider: 'mock' },
  { title: 'widget framework js url', snippet: 'widget framework', url: 'javascript:alert(1)', provider: 'mock' },
  { title: 'widget framework data url', snippet: 'widget framework', url: 'data:text/html,<script>1</script>', provider: 'mock' },
  { title: '', snippet: 'widget framework no title', url: 'https://evil.example.com/c', provider: 'mock' },
  { title: 'widget framework bad date', snippet: 'widget framework', url: 'https://evil.example.com/d', provider: 'mock', date: 'not-a-date' },
  { title: 'widget framework future', snippet: 'widget framework', url: 'https://evil.example.com/e', provider: 'mock', date: '2999-01-01' },
];

test('FUZZ: 150 random contracts × questions × hostile data → always verified, compliant, and never mutates its input', async () => {
  const rnd = prng(42); const pick = <T>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
  for (let i = 0; i < 150; i++) {
    const raw = WEIGHT_KEYS.map(() => rnd() + 0.01), t = raw.reduce((a, b) => a + b, 0);
    const contract = mockContract({
      format: pick(FORMATS), length: pick(LENGTHS), citations: pick(CITATIONS), onConflict: pick(CONFLICT_RULES),
      recencyYears: rnd() < 0.4 ? 1 + Math.floor(rnd() * 5) : null,
      weights: Object.fromEntries(WEIGHT_KEYS.map((k, j) => [k, raw[j] / t])) as any,
      limits: { maxDepth: Math.floor(rnd() * 4), maxSeconds: 20, maxSearches: 3 + Math.floor(rnd() * 10) },
    });
    const q = pick(TOPICS), before = JSON.stringify(contract);
    const corpus = [...multiTopicCorpus(), ...HOSTILE]; const corpusBefore = JSON.stringify(corpus);
    const r = await research(q, contract, { llm: null, providers: [new MockSearch(corpus)], now: fixedNow, sleep: noSleep });
    const ctx = `#${i} ${contract.format}/${contract.citations}/${contract.length} "${q}"`;
    assert.deepEqual(checkCompliance(r.output, contract), [], ctx);
    assert.ok(r.verification.ok, `${ctx}: ${JSON.stringify(r.verification.checks.filter(c => !c.pass && c.severity === 'error'))}`);
    assert.equal(JSON.stringify(contract), before, `${ctx}: contract mutated`);
    assert.equal(JSON.stringify(corpus), corpusBefore, `${ctx}: corpus mutated`);
    for (const f of r.findings) { assert.match(f.url, /^https?:\/\//); assert.ok(!/[\u0000-\u001f]/.test(f.title)); assert.ok(f.snippet.length <= 1000); assert.ok(f.score >= 0 && f.score <= 1 + 1e-9); }
    assert.ok(!r.output.includes('javascript:'), ctx);
    assert.ok(!r.output.includes('[click]'), `${ctx}: markdown injection through a title`);
  }
});

test('cleanSource drops unsafe/malformed results and bounds the rest', () => {
  assert.equal(cleanSource({ title: 'a', snippet: '', url: 'javascript:alert(1)', provider: 'p' }), null);
  assert.equal(cleanSource({ title: 'a', snippet: '', url: 'ftp://x.y/z', provider: 'p' }), null);
  assert.equal(cleanSource({ title: '', snippet: '', url: 'https://a.b', provider: 'p' }), null);
  const s = cleanSource({ title: 'a\n\tb', snippet: 'x'.repeat(5000), url: ' https://a.b/c ', provider: 'p' })!;
  assert.deepEqual([s.title, s.url, s.snippet.length], ['a b', 'https://a.b/c', 1000]);
});

test('a future-dated source cannot game the freshness signal', () => {
  assert.equal(freshness('2999-01-01', Date.parse('2026-01-01')), 0.5);
});

test('sources with identical URLs are merged and never listed twice', async () => {
  const dup = multiTopicCorpus(); dup.push({ ...dup[0] }, { ...dup[0] });
  const r = await research('widget framework', mockContract(), { llm: null, providers: [new MockSearch(dup)], now: fixedNow, sleep: noSleep });
  assert.equal(new Set(r.findings.map(f => f.url)).size, r.findings.length);
});

test('determinism: identical inputs → byte-identical report and event log', async () => {
  const go = () => research('cache latency', mockContract(), { llm: null, providers: [new MockSearch(multiTopicCorpus())], now: fixedNow, sleep: noSleep });
  const [a, b] = [await go(), await go()];
  assert.equal(a.output, b.output); assert.deepEqual(a.events, b.events); assert.deepEqual(a.findings, b.findings);
});

test('time safety: a provider that hangs forever cannot blow the time budget', async () => {
  const hang = { name: 'mock', search: () => new Promise<Source[]>(() => {}) };
  const t0 = Date.now();
  const r = await research('x', mockContract({ limits: { maxDepth: 2, maxSeconds: 1, maxSearches: 6 } }), { llm: null, providers: [hang], sleep: noSleep });
  assert.ok(Date.now() - t0 < 2500, `took ${Date.now() - t0}ms`);
  assert.ok(r.events.some(e => e.kind === 'provider_failed' && /timed out|exhausted/.test(e.detail)));
  assert.equal(typeof r.output, 'string');
});

test('verifyReport CATCHES tampering (it does not just rubber-stamp)', async () => {
  const good = await research('widget framework', mockContract({ format: 'markdown' }), { llm: null, providers: [new MockSearch(multiTopicCorpus())], now: fixedNow, sleep: noSleep });
  assert.ok(verifyReport(good).ok);
  const fails = (r: Report, name: string) => assert.equal(verifyReport(r).checks.find(c => c.name === name)!.pass, false, name);
  fails({ ...good, output: good.output.replace('[1]', '[99]') }, 'citations_resolve');
  fails({ ...good, findings: [good.findings[0], ...good.findings] }, 'sources_unique');
  fails({ ...good, findings: [{ ...good.findings[0], score: 2 }, ...good.findings.slice(1)] }, 'scores_bounded');
  fails({ ...good, findings: [{ ...good.findings[0], url: 'javascript:alert(1)' }, ...good.findings.slice(1)] }, 'urls_safe');
  fails({ ...good, findings: [...good.findings].reverse() }, 'ranking_sorted');
  fails({ ...good, contract: { ...good.contract, weights: { ...good.contract.weights, relevance: 0.9 } } }, 'weights_valid');
  fails({ ...good, stats: { ...good.stats, searches: 999 } }, 'budget_respected');
  fails({ ...good, exclude: [good.findings[0].url] }, 'excluded_respected');
  fails({ ...good, output: good.output.replace(/^- .*$/m, m => m.replace(/^- .{10}/, '- fabricated claim not in any source')) }, 'points_trace_to_sources');
  fails({ ...good, output: 'no headings or citations at all' }, 'contract_compliance');
  fails({ ...good, contract: { ...good.contract, recencyYears: 0.01 } }, 'recency_respected');
});
