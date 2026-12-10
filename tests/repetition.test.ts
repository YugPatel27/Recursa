import { test } from 'node:test';
import assert from 'node:assert/strict';
import { research } from '../src/agent';
import { MockSearch } from '../src/mock';
import { jaccard, tokens } from '../src/evaluator';
import { handleResearch, resetRateLimits } from '../src/handlers';
import { defaultContract } from '../src/contract';
import { AS_OF, TOPICS, fixedNow, mockContract, multiTopicCorpus, noSleep } from './fixtures';
import { Source } from '../src/types';

const run = (q: string, over = {}, corpus: Source[] = multiTopicCorpus(), exclude: string[] = []) =>
  research(q, mockContract({ goal: q, ...over }), { llm: null, providers: [new MockSearch(corpus)], now: fixedNow, sleep: noSleep }, { exclude });
const norm = (s: string) => s.toLowerCase().replace(/\[\^?\d+\]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

test('near-identical sources (same text, different URLs) are collapsed, not repeated', async () => {
  const base = multiTopicCorpus();
  const doc = base.find(d => d.title === 'vector database basics')!;
  const clones: Source[] = [1, 2, 3].map(i => ({ ...doc, url: `https://mirror${i}.example.org/copy`, title: doc.title + (i === 2 ? '!' : '') }));
  const r = await run('vector database', {}, [...clones, ...base]);   // clones first so they are actually retrieved
  const texts = r.findings.map(f => `${f.title} ${f.snippet}`);
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) assert.ok(jaccard(tokens(texts[i]), tokens(texts[j])) < 0.8, `${r.findings[i].url} ≈ ${r.findings[j].url}`);
  assert.ok(r.events.some(e => e.kind === 'near_duplicate_dropped'));
  assert.ok(r.verification.ok, JSON.stringify(r.verification.checks.filter(c => !c.pass)));
});

test('no bullet, row or sentence is repeated inside a report (every format)', async () => {
  for (const format of ['markdown', 'bullets', 'table'] as const) for (const length of ['short', 'long'] as const) {
    const r = await run('python packaging', { format, length });
    const body = r.output.split(/\n## Sources|\n\*\*Sources\*\*|\n## How this was researched/)[0];
    const lines = body.split('\n').filter(l => /^(- |\| \d)/.test(l)).map(norm);
    assert.equal(new Set(lines).size, lines.length, `${format}/${length}: repeated line`);
    assert.ok(r.verification.checks.find(c => c.name === 'no_repeated_points')?.pass ?? true);
  }
});

test('the extractive Summary does not just repeat the Key findings bullets', async () => {
  const r = await run('cache latency', { format: 'markdown', length: 'medium' });
  const summary = norm(r.output.split('## Summary')[1].split('\n## ')[0]);
  const bullets = r.output.split('## Key findings')[1].split('\n## ')[0].split('\n').filter(l => l.startsWith('- ')).map(norm);
  assert.ok(bullets.length > 0);
  for (const b of bullets) assert.ok(!summary.includes(b), `summary repeats bullet: ${b}`);
});

test('DIFFERENT questions get DIFFERENT answers (no canned/repeated response)', async () => {
  const runs = await Promise.all(TOPICS.map(t => run(t)));
  const tops = runs.map(r => r.findings[0].url);
  assert.equal(new Set(tops).size, TOPICS.length, 'every question should have its own top source');
  for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
    const a = new Set(runs[i].findings.map(f => f.url)), b = new Set(runs[j].findings.map(f => f.url));
    const overlap = [...a].filter(u => b.has(u)).length / Math.max(1, Math.min(a.size, b.size));
    assert.ok(overlap < 0.2, `${TOPICS[i]} vs ${TOPICS[j]} share ${(overlap * 100).toFixed(0)}% of sources`);
  }
  const own = ['widget', 'raft', 'cache', 'packaging', 'vector'];
  runs.forEach((r, i) => own.forEach((w, j) => assert.equal(r.output.toLowerCase().includes(w), i === j, `report for "${TOPICS[i]}" ${i === j ? 'misses' : 'leaks'} "${w}"`)));
});

test('the SAME question is stable (deterministic) when the world has not changed', async () => {
  const [a, b, c] = await Promise.all([run('raft consensus'), run('raft consensus'), run('raft consensus')]);
  assert.equal(a.output, b.output); assert.equal(b.output, c.output);
});

test('asking the same question again with "different sources" never repeats a source until exhausted', async () => {
  const seen: string[] = []; const rounds: string[][] = [];
  for (let i = 0; i < 8; i++) {
    const r = await run('widget framework', { length: 'short' }, multiTopicCorpus(), seen);
    const urls = r.findings.map(f => f.url);
    assert.ok(urls.every(u => !seen.includes(u)), `round ${i} repeated a source`);
    assert.ok(r.verification.checks.find(c => c.name === 'excluded_respected')!.pass);
    rounds.push(urls); seen.push(...urls);
    if (!urls.length) { assert.ok(r.events.some(e => e.kind === 'no_results' && /NEW sources/.test(e.detail))); break; }
  }
  assert.ok(rounds.length >= 2 && rounds[0].length > 0 && rounds[1].length > 0, 'second round must still give fresh sources');
  assert.notDeepEqual(rounds[0], rounds[1]);
  assert.equal(new Set(rounds.flat()).size, rounds.flat().length);
});

test('API: exclude list is validated and honoured end to end', async () => {
  resetRateLimits(); const env = { RATE_LIMIT_PER_MIN: '0' };
  const deps = () => ({ llm: null, providers: [new MockSearch(multiTopicCorpus())], now: fixedNow, sleep: noSleep });
  const post = (b: unknown) => handleResearch(new Request('http://x/api', { method: 'POST', body: JSON.stringify(b) }), env, deps());
  const contract = { ...defaultContract('vector database'), sources: ['mock'], length: 'short' };
  const first: any = await (await post({ contract })).json();
  const urls1 = first.findings.map((f: any) => f.url);
  const second: any = await (await post({ contract, exclude: urls1 })).json();
  assert.ok(second.findings.length > 0 && second.findings.every((f: any) => !urls1.includes(f.url)));
  assert.equal((await post({ contract, exclude: 'nope' })).status, 400);
  assert.equal((await post({ contract, exclude: Array(101).fill('https://a.b') })).status, 400);
});
