import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { SearchProvider, Source } from '../src/types';
import { makeProvider } from '../src/search';

/** Records what the live free providers return for a question, so you can LABEL it and backtest offline on real data. */
export async function recordSnapshot(question: string, providers: SearchProvider[], now = Date.now()) {
  const docs: (Source & { rel: null })[] = []; const seen = new Set<string>();
  for (const p of providers) for (const s of await p.search(question, 10).catch(() => [] as Source[])) if (!seen.has(s.url)) { seen.add(s.url); docs.push({ ...s, rel: null }); }
  return { question, asOf: new Date(now).toISOString().slice(0, 10), why: 'recorded snapshot: set each doc.rel to 0-3, add "facts", then it joins the backtest', facts: [] as string[], docs };
}
if (require.main === module) {
  const q = process.argv.slice(2).join(' ');
  if (!q) { console.error('Usage: npm run snapshot -- "your question"'); process.exit(1); }
  const ps = ['wikipedia', 'hackernews', 'arxiv'].map(n => makeProvider(n)!);
  recordSnapshot(q, ps).then(snap => {
    const dir = path.join(__dirname, 'fixtures'); mkdirSync(dir, { recursive: true });
    const file = path.join(dir, q.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) + '.json');
    writeFileSync(file, JSON.stringify(snap, null, 2)); console.log(`Saved ${snap.docs.length} results → ${file}\nNow label each "rel" (0-3). Unlabeled docs are ignored.`);
  });
}
