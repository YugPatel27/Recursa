import { Source } from '../src/types';
import { DEMO_CORPUS } from '../src/mock';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Labeled backtest cases. rel: 0 = irrelevant/misleading, 1 = weak, 2 = good, 3 = ideal.
 * HONESTY NOTE: these cases are hand-built to exercise known ranking trade-offs (freshness vs authority vs keyword spam,
 * foundational-but-old sources, duplicates). They validate the ranking LOGIC and catch regressions; they are not evidence of
 * real-world accuracy. To backtest on real data, record live results with `npm run snapshot` and label them (see README).
 */
export interface LabeledDoc extends Source { rel: number }
export interface Case { id: string; why: string; question: string; asOf: string; docs: LabeledDoc[]; facts: string[] }

const d = (rel: number, title: string, snippet: string, url: string, date?: string): LabeledDoc => ({ rel, title, snippet, url, provider: 'mock', date });

export const CASES: Case[] = [
  { id: 'recency', why: 'the newest release notes must beat stale ones and rumours', question: 'current stable release of the widget framework', asOf: '2026-01-01',
    facts: ['current stable release'],
    docs: [
      d(3, 'Widget framework 5.0 release notes', 'Widget framework 5.0 is the current stable release with a new router.', 'https://docs.widgetfw.example.org/release-5', '2025-11-20'),
      d(2, 'Widget framework 4.2 release notes', 'Widget framework 4.2 was a stable release with bug fixes.', 'https://docs.widgetfw.example.org/release-42', '2024-03-01'),
      d(1, 'Opinion: is the widget framework worth it', 'A blog opinion about the widget framework and its stable release cadence.', 'https://blog.example.com/widget-opinion', '2025-10-02'),
      d(0, 'Widget framework 2.0 announced', 'Announcing the widget framework 2.0 release.', 'https://docs.widgetfw.example.org/release-2', '2019-05-05'),
      d(0, 'Widget framework stable release rumours', 'Forum rumours about the next widget framework stable release.', 'https://forum.example.com/rumours', '2025-12-20'),
      d(0, 'Widget cooking show', 'A cooking show with a widget theme, framework of recipes, stable favourites.', 'https://tv.example.com/widget', '2025-12-29'),
    ] },
  { id: 'spam', why: 'a keyword-stuffed fresh spam page must not outrank a real paper', question: 'effect of caching on api latency', asOf: '2026-01-01',
    facts: ['caching reduces api latency'],
    docs: [
      d(3, 'Caching and tail latency in API gateways', 'We measure how caching reduces API latency at the 95th percentile.', 'https://arxiv.org/abs/2201.00001', '2022-01-04'),
      d(2, 'Lecture notes: caching strategies', 'Lecture notes on caching strategies and their effect on API latency.', 'https://cs.example.edu/caching-notes', '2023-09-01'),
      d(2, 'Cache (computing)', 'A cache stores data so future requests are served faster, reducing latency.', 'https://en.wikipedia.org/wiki/Cache_(computing)', '2025-08-08'),
      d(1, 'Ask HN: does caching help API latency?', 'Discussion thread about caching and API latency.', 'https://news.ycombinator.com/item?id=111', '2025-06-01'),
      d(1, 'Caching issue thread', 'my api latency is high, caching effect unclear', 'https://forum.example.com/t/9', '2025-03-03'),
      d(0, 'Caching latency API effect miracle trick', 'Effect of caching on api latency: miracle caching trick for api latency, caching latency effect.', 'https://seo-spam.example.net/miracle', '2025-12-30'),
    ] },
  { id: 'foundational', why: 'an old foundational paper must still rank near the top (punishes pure recency)', question: 'how does the raft consensus algorithm work', asOf: '2026-01-01',
    facts: ['consensus algorithm'],
    docs: [
      d(3, 'In search of an understandable consensus algorithm (Raft)', 'Raft is a consensus algorithm that works by electing a leader and replicating a log.', 'https://raft.example.edu/paper', '2014-06-01'),
      d(3, 'Raft (algorithm)', 'Raft is a consensus algorithm designed to be easy to understand, using leader election and log replication.', 'https://en.wikipedia.org/wiki/Raft_(algorithm)', '2025-09-01'),
      d(2, 'Raft explained in 10 minutes', 'Walkthrough of raft leader election and log replication.', 'https://blog.example.com/raft-explained', '2025-11-11'),
      d(1, 'Raft consensus visualised', 'An animation of how raft consensus behaves.', 'https://news.ycombinator.com/item?id=222', '2025-12-01'),
      d(1, 'Why we left raft for another consensus algorithm', 'Opinion on switching consensus algorithm from raft.', 'https://blog.example.com/left-raft', '2025-12-15'),
      d(0, 'Raft boat building guide', 'How to build a raft boat from logs.', 'https://hobby.example.com/raft-boat', '2025-12-28'),
    ] },
  { id: 'duplicates', why: 'duplicate URLs and a homonym must not crowd out the real docs', question: 'python packaging best practices', asOf: '2026-01-01',
    facts: ['pyproject.toml'],
    docs: [
      d(3, 'Python packaging user guide', 'Official guide to python packaging best practices with pyproject.toml.', 'https://packaging.python.org/guide', '2025-10-01'),
      d(3, 'Python packaging user guide', 'Official guide to python packaging best practices with pyproject.toml.', 'https://packaging.python.org/guide', '2025-10-01'),
      d(3, 'Packaging python projects tutorial', 'Tutorial on python packaging projects and publishing best practices.', 'https://packaging.python.org/tutorial', '2025-09-01'),
      d(2, 'Setuptools quickstart', 'Python packaging with setuptools, a quickstart for best practices.', 'https://setuptools.example.org/quickstart', '2025-05-01'),
      d(1, 'Old forum answer on python packaging', 'python packaging old advice using setup.py', 'https://forum.example.com/q/1', '2020-01-01'),
      d(0, 'Pythons escape packaging plant', 'Snake pythons escape from a packaging plant.', 'https://news.example.com/snakes', '2025-12-01'),
    ] },
  { id: 'rag', why: 'sanity case on the bundled demo corpus', question: 'vector databases for RAG', asOf: '2025-07-01',
    facts: ['similarity search'],
    docs: [...DEMO_CORPUS.map((s, i): LabeledDoc => ({ ...s, rel: [3, 2, 3, 2, 2, 3, 2][i] })),
      d(0, 'Vector clip art database', 'A database of vector clip art images for graphic designers, unrelated to embeddings or databases for RAG.', 'https://example.org/clipart', '2025-06-01')] },
];

/** Real recorded snapshots that YOU have labeled (backtest/fixtures/*.json). Docs with rel === null are ignored. */
export function loadFixtureCases(dir = path.join(__dirname, 'fixtures')): Case[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f => {
    try {
      const j = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
      const docs = (j.docs ?? []).filter((x: any) => Number.isInteger(x.rel) && x.rel >= 0 && x.rel <= 3);
      return docs.some((x: any) => x.rel >= 2) ? [{ id: f.replace(/\.json$/, ''), why: j.why ?? 'recorded', question: j.question, asOf: j.asOf, docs, facts: j.facts?.length ? j.facts : [] } as Case] : [];
    } catch { return []; }
  });
}
