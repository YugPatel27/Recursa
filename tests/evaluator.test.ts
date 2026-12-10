import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authority, freshness, informationGain, passesRecency, rank } from '../src/evaluator';
import { Finding } from '../src/types';

const NOW = Date.parse('2026-01-01');
const f = (title: string, url: string, snippet: string, date?: string, provider = 'mock'): Finding =>
  ({ title, url, snippet, provider, date, query: 'q', depth: 0, score: 0 });

test('relevant, authoritative, fresh sources outrank irrelevant stale ones', () => {
  const good = f('Vector database guide', 'https://arxiv.org/abs/1', 'vector database design', '2025-12-01', 'arxiv');
  const bad = f('Cooking pasta', 'https://blog.example.com/p', 'boil water', '2015-01-01');
  const r = rank([bad, good], 'vector database', NOW);
  assert.equal(r[0].url, good.url);
  assert.ok(r[0].score > r[1].score);
});

test('agreement rewards corroboration from independent sources', () => {
  const a = f('Vector database indexing', 'https://a.org/1', 'x', '2025-01-01', 'wikipedia');
  const b = f('Vector database indexing methods', 'https://b.org/1', 'y', '2025-01-01', 'hackernews');
  const lone = f('Unrelated gardening topic', 'https://c.org/1', 'z', '2025-01-01', 'arxiv');
  const r = rank([a, b, lone], 'q', NOW);
  assert.ok(r.find(x => x.url === a.url)!.signals!.agreement > 0);
  assert.equal(r.find(x => x.url === lone.url)!.signals!.agreement, 0);
});

test('signals: authority, freshness, recency filter, information gain', () => {
  assert.ok(authority(f('', 'https://x.edu/a', '')) > authority(f('', 'https://news.ycombinator.com/item?id=1', '')));
  assert.ok(freshness('2025-12-01', NOW) > freshness('2015-01-01', NOW));
  assert.equal(freshness(undefined, NOW), 0.5);
  assert.equal(passesRecency(f('', 'u', '', '2015-01-01'), 3, NOW), false);
  assert.equal(passesRecency(f('', 'u', '', '2025-06-01'), 3, NOW), true);
  assert.equal(passesRecency(f('', 'u', ''), 3, NOW), true);
  assert.equal(informationGain(2, 8), 0.25);
  assert.equal(informationGain(0, 0), 0);
});
