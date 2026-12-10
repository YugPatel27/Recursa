import { Source } from '../src/types';
import { Contract } from '../src/types';
import { defaultContract } from '../src/contract';

export const AS_OF = Date.parse('2026-01-01T00:00:00Z');
export const fixedNow = () => AS_OF;
export const noSleep = async () => {};

const ANGLES: [string, string][] = [
  ['basics', 'An introduction covering the fundamental concepts and terminology.'],
  ['history', 'The origins, early versions and how the idea evolved over many years.'],
  ['benchmarks', 'Measured performance numbers, throughput charts and test methodology.'],
  ['criticism', 'Common complaints, limitations, hidden costs and failure stories.'],
  ['alternatives', 'Competing approaches and when a different option is the better pick.'],
  ['tutorial', 'A step by step walkthrough with setup instructions and worked examples.'],
];
export const TOPICS = ['widget framework', 'raft consensus', 'cache latency', 'python packaging', 'vector database'];

/** 5 topics × 6 distinct angles = 30 docs; docs of different topics share no vocabulary. */
export function multiTopicCorpus(): Source[] {
  const out: Source[] = [];
  const hosts = ['en.wikipedia.org', 'arxiv.org', 'news.ycombinator.com', 'docs.example.edu', 'blog.example.com', 'forum.example.com'];
  TOPICS.forEach((t, ti) => ANGLES.forEach(([angle, text], k) => out.push({
    title: `${t} ${angle}`, snippet: `${text} Subject: ${t} ${angle}.`,
    url: `https://${hosts[k]}/${t.replace(/ /g, '-')}/${angle}`, provider: 'mock',
    date: new Date(AS_OF - (ti * 6 + k + 1) * 30 * 864e5).toISOString(),
  })));
  return out;
}

export const mockContract = (over: Partial<Contract> = {}): Contract =>
  ({ ...defaultContract('x'), sources: ['mock'], limits: { maxDepth: 2, maxSeconds: 20, maxSearches: 12 }, ...over });
