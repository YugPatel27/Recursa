import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROFILES, WEIGHT_KEYS, formulaText, parseWeights, validateContract, validateWeights, defaultContract } from '../src/contract';
import { applyAnswers, nextQuestions } from '../src/clarifier';
import { rank } from '../src/evaluator';
import { research } from '../src/agent';
import { MockSearch } from '../src/mock';
import { handleResearch, resetRateLimits } from '../src/handlers';
import { AS_OF, fixedNow, mockContract, multiTopicCorpus, noSleep } from './fixtures';
import { Finding } from '../src/types';

const sum = (w: Record<string, number>) => Object.values(w).reduce((a, b) => a + b, 0);

test('every built-in profile is itself a valid formula', () => {
  for (const [name, w] of Object.entries(PROFILES)) { const r = validateWeights(w); assert.ok(r.ok, name); assert.ok(Math.abs(sum(r.ok ? (r.weights as any) : {}) - 1) < 1e-9); }
});

test('validateWeights rejects bad formulas with a precise reason', () => {
  const ok = { ...PROFILES.balanced };
  const bad = (w: unknown) => { const r = validateWeights(w); assert.equal(r.ok, false); return r.ok ? '' : r.error; };
  assert.match(bad({ ...ok, relevance: 0.9 }), /sum to 1/);
  assert.match(bad({ ...ok, relevance: -0.1 }), /between 0 and 1/);
  assert.match(bad({ ...ok, relevance: NaN }), /between 0 and 1/);
  assert.match(bad({ ...ok, relevance: '0.35' }), /between 0 and 1/);
  assert.match(bad({ ...ok, relevance: 1.5 }), /between 0 and 1/);
  assert.match(bad({ relevance: 1 }), /missing weight/);
  assert.match(bad({ ...ok, bogus: 0 }), /unknown weight/);
  assert.match(bad(null), /object/);
  assert.match(bad([]), /object/);
});

test('validateWeights tolerates rounding (±0.01) and normalises to exactly 1', () => {
  const r = validateWeights({ relevance: 0.4, authority: 0.3, freshness: 0.2, agreement: 0.095, uniqueness: 0 });
  assert.ok(r.ok && Math.abs(sum(r.weights as any) - 1) < 1e-12);
});

test('parseWeights accepts fractions, percentages and named pairs; rejects junk', () => {
  for (const s of ['0.4,0.3,0.2,0.1,0', '40,30,20,10,0', '40 30 20 10 0', 'relevance=0.4,authority=0.3,freshness=0.2,agreement=0.1,uniqueness=0']) {
    const r = parseWeights(s); assert.ok(r.ok, s); if (r.ok) assert.ok(Math.abs(r.weights.relevance - 0.4) < 1e-9, s);
  }
  assert.equal(parseWeights('').ok, false);
  assert.equal(parseWeights('1,2,3').ok, false);
  assert.equal(parseWeights('a,b,c,d,e').ok, false);
  assert.equal(parseWeights('0.5,0.5,0.5,0.5,0.5').ok, false);
  assert.equal(parseWeights('relevance=1,authority=0').ok, false);
});

test('the interview ASKS for the ranking formula and explains why a custom one is rejected', () => {
  const full: any = { goal: 'x', audience: 'general', format: 'markdown', length: 'medium', citations: 'inline', sources: ['mock'], recencyYears: null, onConflict: 'show_both' };
  const q = nextQuestions(full)[0];
  assert.equal(q.id, 'formula'); assert.match(q.text, /relevance, authority, freshness, agreement, uniqueness/);
  const r = applyAnswers(full, { formula: '0.5,0.5,0.5,0.5,0.5' });
  assert.deepEqual(r.rejected, ['formula']); assert.match(r.reasons.formula, /sum to 1/);
  assert.equal(nextQuestions(r.partial)[0].id, 'formula'); // asked again
  const good = applyAnswers(full, { formula: '40,30,20,10,0' });
  assert.deepEqual(good.rejected, []); assert.ok(Math.abs(good.partial.weights!.authority - 0.3) < 1e-9);
  assert.deepEqual(applyAnswers(full, { formula: '3' }).partial.weights, PROFILES.authority_first); // by number
  assert.deepEqual(applyAnswers(full, { formula: 'recency_first' }).partial.weights, PROFILES.recency_first);
});

test('the confirmation screen shows the formula the user chose', () => {
  const p: any = { ...defaultContract('x'), confirmed: false, weights: PROFILES.recency_first };
  assert.match(nextQuestions(p)[0].text, new RegExp(formulaText(PROFILES.recency_first).replace(/[.·+]/g, '\\$&')));
});

test('scores always lie in [0,1] for ANY valid weights (property test)', () => {
  let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const docs = multiTopicCorpus().slice(0, 12).map((s): Finding => ({ ...s, query: 'q', depth: 0, score: 0 }));
  for (let i = 0; i < 200; i++) {
    const raw = WEIGHT_KEYS.map(() => rnd()); const t = raw.reduce((a, b) => a + b, 0);
    const w: any = Object.fromEntries(WEIGHT_KEYS.map((k, j) => [k, raw[j] / t]));
    for (const f of rank(docs, 'widget framework basics', AS_OF, w)) assert.ok(f.score >= 0 && f.score <= 1 + 1e-9, `score ${f.score}`);
  }
});

test('the chosen formula really changes the ranking (freshness vs authority)', () => {
  const mk = (title: string, url: string, date: string): Finding => ({ title, url, snippet: 'topic alpha details', provider: 'mock', date, query: 'q', depth: 0, score: 0 });
  const old = mk('alpha old authoritative', 'https://cs.example.edu/a', '2012-01-01'), fresh = mk('alpha fresh blog', 'https://blog.example.com/a', '2025-12-30');
  assert.equal(rank([old, fresh], 'alpha', AS_OF, PROFILES.authority_first)[0].url, old.url);
  assert.equal(rank([old, fresh], 'alpha', AS_OF, PROFILES.recency_first)[0].url, fresh.url);
});

test('the agent uses the contract formula and reports it', async () => {
  const run = (weights: any) => research('widget framework', mockContract({ weights }), { llm: null, providers: [new MockSearch(multiTopicCorpus())], now: fixedNow, sleep: noSleep });
  const a = await run(PROFILES.authority_first), b = await run(PROFILES.recency_first);
  assert.ok(a.verification.ok && b.verification.ok);
  assert.match(a.output, /0\.5·authority/); assert.match(b.output, /0\.45·freshness/);
  assert.notDeepEqual(a.findings.map(f => f.url), b.findings.map(f => f.url));
});

test('API rejects an invalid formula with 400 and a reason; accepts a valid one', async () => {
  resetRateLimits();
  const post = (contract: unknown) => handleResearch(new Request('http://x/api', { method: 'POST', body: JSON.stringify({ contract }) }), { RATE_LIMIT_PER_MIN: '0' },
    { llm: null, providers: [new MockSearch(multiTopicCorpus())], now: fixedNow, sleep: noSleep });
  const r = await post({ ...defaultContract('x'), sources: ['mock'], weights: { ...PROFILES.balanced, relevance: 0.9 } });
  assert.equal(r.status, 400); assert.match(JSON.stringify(await r.json()), /sum to 1/);
  assert.equal((await post({ ...defaultContract('widget framework'), sources: ['mock'], weights: PROFILES.relevance_first })).status, 200);
  assert.equal(validateContract({ ...defaultContract('x'), weights: undefined }).ok, true); // omitted → balanced default
});
