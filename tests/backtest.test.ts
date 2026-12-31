import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CASES, loadFixtureCases } from '../backtest/dataset';
import { dcg, endToEnd, leaveOneOut, mean, mrr, ndcgAtK, optimize, precisionAtK, rankingBacktest, recallAtK, simplex, allCases } from '../backtest/engine';
import { recordSnapshot } from '../backtest/snapshot';
import { PROFILES, WEIGHT_KEYS, validateWeights } from '../src/contract';
import { MockSearch } from '../src/mock';

test('metrics are mathematically correct (hand-computed values)', () => {
  assert.ok(Math.abs(dcg([3, 2, 0], 3) - (7 + 3 / Math.log2(3))) < 1e-12);
  assert.equal(ndcgAtK([3, 2, 1], [3, 2, 1, 0], 3), 1);                 // already ideal
  assert.ok(Math.abs(ndcgAtK([0, 2, 3], [3, 2, 0], 3) - (3 / Math.log2(3) + 7 / 2) / (7 + 3 / Math.log2(3))) < 1e-12);
  assert.equal(ndcgAtK([0, 0], [0, 0], 2), 0);                           // no relevant docs → defined as 0, not NaN
  assert.equal(precisionAtK([3, 0, 2, 0], 4), 0.5); assert.equal(recallAtK([3, 0, 0], [3, 2, 2], 3), 1 / 3);
  assert.equal(mrr([0, 0, 3]), 1 / 3); assert.equal(mrr([0, 1]), 0);
  assert.deepEqual(mean([{ a: 1, b: 2 }, { a: 3, b: 4 }]), { a: 2, b: 3 });
});

test('dataset integrity: valid labels, an ideal doc per case, parseable dates, facts present', () => {
  assert.ok(CASES.length >= 5);
  for (const c of CASES) {
    assert.ok(c.docs.some(d => d.rel === 3), `${c.id} needs a rel=3 doc`); assert.ok(c.docs.some(d => d.rel === 0), `${c.id} needs a rel=0 distractor`);
    assert.ok(c.docs.every(d => Number.isInteger(d.rel) && d.rel >= 0 && d.rel <= 3 && /^https:\/\//.test(d.url)), c.id);
    assert.ok(!isNaN(Date.parse(c.asOf)) && c.facts.length > 0, c.id);
    assert.ok(c.docs.every(d => !d.date || Date.parse(d.date) <= Date.parse(c.asOf)), `${c.id}: no doc may be dated after the as-of date (look-ahead bias)`);
    const urls = c.docs.filter((d, i, a) => a.findIndex(x => x.url === d.url) !== i); for (const dup of urls) assert.ok(c.docs.filter(d => d.url === dup.url).every(d => d.rel === dup.rel), `${c.id}: duplicate URL with conflicting labels`);
  }
});

test('REGRESSION GATE: the default formula + full agent do not regress vs the saved baseline', async () => {
  const base = JSON.parse(readFileSync(path.join(__dirname, '../backtest/baseline.json'), 'utf8')).balanced;
  const rs = await Promise.all(CASES.map(c => endToEnd(c, PROFILES.balanced))); const m = mean(rs.map(r => ({ ndcg3: r.ndcg3, factCoverage: r.factCoverage })));
  assert.ok(m.ndcg3 >= base.ndcg3 - 0.02, `nDCG@3 ${m.ndcg3.toFixed(3)} < baseline ${base.ndcg3.toFixed(3)}`);
  assert.ok(m.factCoverage >= base.factCoverage - 0.05);
  assert.ok(rs.every(r => r.verified && r.complianceIssues === 0), 'every backtest report must verify and comply');
});

test('time-travel: the same documents rank differently as of different dates (freshness is evaluated historically)', () => {
  const c = CASES.find(x => x.id === 'recency')!, w = PROFILES.recency_first;
  const now = rankingBacktest(c, w).ndcg3, past = rankingBacktest({ ...c, asOf: '2020-01-01' }, w).ndcg3;
  assert.notEqual(now, past);
});

test('different formulas produce measurably different outcomes (the formula matters, and the backtest can see it)', () => {
  const spam = CASES.find(x => x.id === 'spam')!;
  const scores = Object.values(PROFILES).map(w => rankingBacktest(spam, w).ndcg3);
  assert.ok(Math.max(...scores) - Math.min(...scores) > 0.3, scores.join(','));
});

test('grid search enumerates only valid formulas; optimizer + leave-one-out run and are consistent', () => {
  let n = 0; for (const w of simplex(0.1)) { n++; assert.ok(validateWeights(w).ok); }
  assert.equal(n, 1001);
  const best = optimize(CASES); assert.ok(validateWeights(best.weights).ok);
  assert.ok(best.score >= CASES.reduce((a, c) => a + rankingBacktest(c, PROFILES.balanced).ndcg3, 0) / CASES.length - 1e-9, 'optimum cannot be worse than a candidate it searched');
  const cv = leaveOneOut(CASES); assert.equal(cv.folds.length, CASES.length);
  assert.ok(cv.trainNdcg >= cv.optimizedHeldOut - 1e-9, 'held-out score should not exceed in-sample score on average (overfit gap ≥ 0)');
  for (const fold of cv.folds) WEIGHT_KEYS.forEach(k => assert.ok(fold.weights[k] >= 0 && fold.weights[k] <= 1));
});

test('snapshot recorder + fixture loader: record live-shaped results, label them, and they join the backtest', async () => {
  const mock = new MockSearch(CASES[0].docs);
  const snap = await recordSnapshot('widget framework release', [mock], Date.parse('2026-01-01'));
  assert.ok(snap.docs.length > 0 && snap.docs.every(d => d.rel === null)); assert.equal(snap.asOf, '2026-01-01');
  assert.deepEqual(snap.providerResults, [{
    provider: 'mock', status: 'ok', results: CASES[0].docs.length,
    added: new Set(CASES[0].docs.map(doc => doc.url)).size,
    duplicates: CASES[0].docs.length - new Set(CASES[0].docs.map(doc => doc.url)).size,
  }]);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fx-'));
  assert.equal(loadFixtureCases(dir).length, 0);
  writeFileSync(path.join(dir, 'unlabeled.json'), JSON.stringify(snap)); assert.equal(loadFixtureCases(dir).length, 0, 'unlabeled snapshots must be ignored');
  writeFileSync(path.join(dir, 'labeled.json'), JSON.stringify({ ...snap, facts: [], docs: snap.docs.map((d, i) => ({ ...d, rel: i === 0 ? 3 : 0 })) }));
  const loaded = loadFixtureCases(dir); assert.equal(loaded.length, 1); assert.equal(loaded[0].docs[0].rel, 3);
  assert.ok(allCases().length >= CASES.length);
});

test('snapshot preserves healthy provider results and reports individual provider failures', async () => {
  const docs = CASES[0].docs.slice(0, 1);
  const snapshot = await recordSnapshot('live provider diagnostics', [
    { name: 'healthy', search: async () => docs },
    { name: 'unavailable', search: async () => { throw new Error('HTTP 503 from example.org'); } },
    { name: 'duplicate', search: async () => docs },
  ]);
  assert.deepEqual(snapshot.providerResults, [
    { provider: 'healthy', status: 'ok', results: 1, added: 1, duplicates: 0 },
    { provider: 'unavailable', status: 'error', results: 0, added: 0, duplicates: 0, error: 'HTTP 503 from example.org' },
    { provider: 'duplicate', status: 'ok', results: 1, added: 0, duplicates: 1 },
  ]);
  assert.equal(snapshot.docs.length, 1);
  assert.equal(snapshot.docs[0].rel, null);
});

test('snapshot reports an all-provider outage without manufacturing empty results', async () => {
  const snapshot = await recordSnapshot('all providers unavailable', [
    { name: 'down-1', search: async () => { throw new Error('network timeout'); } },
    { name: 'down-2', search: async () => { throw new Error('HTTP 503'); } },
  ]);
  assert.equal(snapshot.docs.length, 0);
  assert.ok(snapshot.providerResults.every(result => result.status === 'error'));
  assert.deepEqual(snapshot.providerResults.map(result => result.error), ['network timeout', 'HTTP 503']);
});
