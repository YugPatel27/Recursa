import { Contract, SearchProvider, Source } from './types';

export type FetchFn = typeof fetch;
const UA = 'recursa-research-agent/0.1 (free open-source project)';

async function get(fetchFn: FetchFn, url: string): Promise<Response> {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': UA } });
  if (!res.ok) {
    const e: any = new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
    e.fatal = res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408;
    throw e;
  }
  return res;
}
const decode = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();

export function wikipedia(fetchFn: FetchFn = fetch): SearchProvider {
  return { name: 'wikipedia', async search(q, n) {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=${n}&format=json&origin=*`;
    const j: any = await (await get(fetchFn, url)).json();
    return (j?.query?.search ?? []).map((r: any): Source => ({
      title: r.title, snippet: decode(r.snippet ?? ''), provider: 'wikipedia', date: r.timestamp,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(r.title).replace(/ /g, '_'))}`,
    }));
  } };
}

export function hackernews(fetchFn: FetchFn = fetch): SearchProvider {
  return { name: 'hackernews', async search(q, n) {
    const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=${n}`;
    const j: any = await (await get(fetchFn, url)).json();
    return (j?.hits ?? []).filter((h: any) => h.title).map((h: any): Source => ({
      title: h.title, provider: 'hackernews', date: h.created_at,
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      snippet: decode(h.story_text ?? '') || `${h.title} (${h.points ?? 0} points, ${h.num_comments ?? 0} comments on Hacker News)`,
    }));
  } };
}

/** arXiv asks API users to wait ~3s between requests, so this provider throttles itself. */
export function arxiv(fetchFn: FetchFn = fetch, minIntervalMs = 3000, sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms))): SearchProvider {
  let last = 0;
  return { name: 'arxiv', async search(q, n) {
    const wait = last + minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(q)}&max_results=${n}&sortBy=relevance`;
    const xml = await (await get(fetchFn, url)).text();
    const pick = (s: string, tag: string) => decode((s.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`)) ?? [])[1] ?? '');
    return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m): Source => ({
      title: pick(m[1], 'title'), snippet: pick(m[1], 'summary'), url: pick(m[1], 'id'), provider: 'arxiv', date: pick(m[1], 'published'),
    }));
  } };
}

export function makeProvider(name: string, fetchFn: FetchFn = fetch): SearchProvider | null {
  switch (name) { case 'wikipedia': return wikipedia(fetchFn); case 'hackernews': return hackernews(fetchFn); case 'arxiv': return arxiv(fetchFn); default: return null; }
}

/** Search patterns rotated per sub-question. First entry is always the plain keyword query. */
export function expandQueries(q: string, c?: Pick<Contract, 'recencyYears'>): { pattern: string; query: string }[] {
  const words = q.trim().split(/\s+/);
  const out = [
    { pattern: 'keyword', query: q.trim() },
    { pattern: 'question', query: /^(what|why|how|when|who|which)\b/i.test(q) ? `${q} explained` : `what is ${q}` },
    { pattern: 'contrarian', query: `${q} criticism problems` },
    { pattern: 'comparison', query: `${q} vs alternatives` },
  ];
  if (words.length <= 6) out.push({ pattern: 'exact', query: `"${q.trim()}"` });
  if (c?.recencyYears) out.push({ pattern: 'recent', query: `${q} ${new Date().getFullYear()}` });
  const seen = new Set<string>();
  return out.filter(x => !seen.has(x.query) && !!seen.add(x.query));
}

const NOISE = new Set(['the', 'and', 'for', 'with', 'what', 'how', 'why', 'are', 'was', 'vs', 'about', 'into', 'from', 'that', 'this', 'site']);
/** Self-healing query rewrite: strip operators/quotes/noise and keep the strongest keywords. */
export function rewriteQuery(q: string): string {
  return q.toLowerCase().replace(/\b\w+:\S+/g, ' ').replace(/["'()]/g, ' ').split(/\s+/)
    .filter(w => w.length > 2 && !NOISE.has(w)).slice(0, 4).join(' ');
}
