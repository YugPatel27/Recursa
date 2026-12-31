import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { SearchProvider, Source } from '../src/types';
import { makeProvider } from '../src/search';

export interface SnapshotProviderResult {
  provider: string;
  status: 'ok' | 'error';
  results: number;
  added: number;
  duplicates: number;
  error?: string;
}

/** Records what the live free providers return for a question, so you can LABEL it and backtest offline on real data. */
export async function recordSnapshot(question: string, providers: SearchProvider[], now = Date.now()) {
  const docs: (Source & { rel: null })[] = [];
  const seen = new Set<string>();
  const results = await Promise.all(providers.map(async (provider): Promise<
    { provider: SearchProvider; sources: Source[] } | { provider: SearchProvider; error: string }
  > => {
    try {
      return { provider, sources: await provider.search(question, 10) };
    } catch (error) {
      return { provider, error: error instanceof Error ? error.message : String(error) };
    }
  }));
  const providerResults: SnapshotProviderResult[] = [];
  for (const result of results) {
    if (!('sources' in result)) {
      providerResults.push({
        provider: result.provider.name, status: 'error', results: 0, added: 0, duplicates: 0,
        error: result.error.slice(0, 300),
      });
      continue;
    }
    let added = 0;
    let duplicates = 0;
    for (const source of result.sources) {
      if (seen.has(source.url)) {
        duplicates++;
        continue;
      }
      seen.add(source.url);
      docs.push({ ...source, rel: null });
      added++;
    }
    providerResults.push({
      provider: result.provider.name, status: 'ok', results: result.sources.length, added, duplicates,
    });
  }
  return {
    question,
    asOf: new Date(now).toISOString().slice(0, 10),
    why: 'recorded snapshot: set each doc.rel to 0-3, add "facts", then it joins the backtest',
    facts: [] as string[],
    providerResults,
    docs,
  };
}
if (require.main === module) {
  const q = process.argv.slice(2).join(' ').trim();
  if (!q) { console.error('Usage: npm run snapshot -- "your question"'); process.exitCode = 1; }
  else {
    const ps = ['wikipedia', 'hackernews', 'arxiv']
      .map(name => makeProvider(name))
      .filter((provider): provider is SearchProvider => provider !== null);
    recordSnapshot(q, ps).then(snap => {
      console.log('Provider results:');
      for (const result of snap.providerResults) {
        const summary = result.status === 'error'
          ? `failed — ${result.error}`
          : `${result.results} returned, ${result.added} added, ${result.duplicates} duplicate`;
        console.log(`  ${result.provider}: ${summary}`);
      }
      if (!snap.providerResults.some(result => result.status === 'ok')) {
        console.error('No provider search succeeded; no snapshot was saved.');
        process.exitCode = 1;
        return;
      }
      if (!snap.docs.length) {
        console.error('Providers succeeded but returned no results; no snapshot was saved.');
        process.exitCode = 1;
        return;
      }
      const dir = path.join(__dirname, 'fixtures');
      const file = path.join(dir, q.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40) + '.json');
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify(snap, null, 2));
        console.log(`Saved ${snap.docs.length} unique results → ${file}\nNow label each "rel" (0-3). Unlabeled docs are ignored.`);
      } catch (error) {
        console.error(`Could not save snapshot: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    }).catch(error => {
      console.error(`Could not record snapshot: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
  }
}
