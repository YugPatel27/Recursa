import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arxiv, expandQueries, hackernews, rewriteQuery, wikipedia } from '../src/search';
import { makeLLM } from '../src/llm';

const fakeFetch = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

test('wikipedia adapter parses results and strips HTML', async () => {
  const body = JSON.stringify({ query: { search: [{ title: 'Vector database', snippet: 'A <span class="x">vector</span> &quot;db&quot;', timestamp: '2025-01-01T00:00:00Z' }] } });
  const [r] = await wikipedia(fakeFetch(body)).search('vector', 3);
  assert.equal(r.url, 'https://en.wikipedia.org/wiki/Vector_database');
  assert.equal(r.snippet, 'A vector "db"');
  assert.equal(r.provider, 'wikipedia');
});

test('hackernews adapter parses hits and falls back to the item URL', async () => {
  const body = JSON.stringify({ hits: [{ title: 'Show HN: X', objectID: '42', points: 10, num_comments: 3, created_at: '2025-02-02' }, { objectID: '1' }] });
  const res = await hackernews(fakeFetch(body)).search('x', 5);
  assert.equal(res.length, 1);
  assert.equal(res[0].url, 'https://news.ycombinator.com/item?id=42');
});

test('arxiv adapter parses Atom XML', async () => {
  const xml = `<feed><entry><id>http://arxiv.org/abs/1</id><title>Paper  One</title><summary>About things.</summary><published>2024-05-05T00:00:00Z</published></entry></feed>`;
  const [r] = await arxiv(fakeFetch(xml), 0).search('things', 2);
  assert.deepEqual([r.title, r.url, r.provider], ['Paper One', 'http://arxiv.org/abs/1', 'arxiv']);
});

test('adapters throw on HTTP errors; 4xx (except 429) is fatal, 5xx is retryable', async () => {
  await assert.rejects(wikipedia(fakeFetch('', 404)).search('x', 1), (e: any) => e.fatal === true);
  await assert.rejects(wikipedia(fakeFetch('', 503)).search('x', 1), (e: any) => e.fatal === false);
  await assert.rejects(wikipedia(fakeFetch('', 429)).search('x', 1), (e: any) => e.fatal === false);
});

test('expandQueries produces varied patterns with the keyword query first', () => {
  const p = expandQueries('vector databases', { recencyYears: 2 });
  assert.equal(p[0].pattern, 'keyword');
  for (const pat of ['question', 'contrarian', 'comparison', 'exact', 'recent']) assert.ok(p.some(x => x.pattern === pat), pat);
  assert.equal(new Set(p.map(x => x.query)).size, p.length);
});

test('rewriteQuery strips operators, quotes and noise', () => {
  assert.equal(rewriteQuery('"what is the best vector database" site:example.org'), 'best vector database');
});

test('makeLLM defaults to none (free, no setup) and requires free-tagged hosted models', () => {
  assert.equal(makeLLM({}), null);
  assert.throws(() => makeLLM({ LLM_PROVIDER: 'openrouter' }), /needs OPENROUTER_API_KEY/);
  assert.throws(() => makeLLM({ LLM_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'test', LLM_MODEL: 'paid/model' }), /ending in :free/);
  assert.match(makeLLM({ LLM_PROVIDER: 'ollama' })!.name, /ollama/);
});
