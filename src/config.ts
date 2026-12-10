import { Deps, SearchProvider } from './types';
import { makeLLM } from './llm';
import { makeProvider } from './search';
import { DEMO_CORPUS, MockSearch } from './mock';

export function buildDeps(env: Record<string, string | undefined> = process.env, opts: { offline?: boolean } = {}): Deps {
  const providers: SearchProvider[] = opts.offline
    ? [new MockSearch(DEMO_CORPUS)]
    : (env.SEARCH_PROVIDERS ?? 'wikipedia,hackernews,arxiv').split(',').map(s => makeProvider(s.trim())).filter((p): p is SearchProvider => !!p);
  return { llm: opts.offline ? null : makeLLM(env), providers };
}
