/** HTTP load driver. Default: starts the app in-process with an offline corpus (free, no network). Or: --url https://your-app.vercel.app */
import type { AddressInfo } from 'node:net';
import { createServer } from '../src/server';
import { MockSearch, DEMO_CORPUS } from '../src/mock';
import { defaultContract } from '../src/contract';

const arg = (k: string, d: string) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const pct = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];

(async () => {
  const total = +arg('requests', '300'), conc = +arg('concurrency', '30'), maxP95 = +arg('max-p95', '3000'), url = arg('url', '');
  const key = arg('key', ''); let server: ReturnType<typeof createServer> | undefined; let base = url;
  if (!url) { server = createServer({ RATE_LIMIT_PER_MIN: '0' }, { llm: null, providers: [new MockSearch(DEMO_CORPUS)] }); await new Promise<void>(r => server!.listen(0, r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; }
  const sources = url ? ['wikipedia', 'hackernews'] : ['mock'];
  const body = JSON.stringify({ contract: { ...defaultContract('vector databases for RAG'), sources, limits: { maxDepth: 1, maxSeconds: 20, maxSearches: 6 } } });
  const lat: number[] = [], codes: Record<string, number> = {}; let next = 0; const t0 = performance.now();
  await Promise.all(Array.from({ length: conc }, async () => { while (next++ < total) {
    const s = performance.now();
    try { const r = await fetch(base + '/api/research', { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { 'x-access-key': key } : {}) }, body }); codes[r.status] = (codes[r.status] ?? 0) + 1; await r.arrayBuffer(); }
    catch { codes.error = (codes.error ?? 0) + 1; }
    lat.push(performance.now() - s);
  } }));
  const secs = (performance.now() - t0) / 1000; server?.close();
  const bad = Object.entries(codes).filter(([c]) => c !== '200').reduce((a, [, n]) => a + n, 0);
  console.log(`target=${base}\nrequests=${total} concurrency=${conc} duration=${secs.toFixed(1)}s rps=${(total / secs).toFixed(1)}`);
  console.log(`latency ms: p50=${pct(lat, .5).toFixed(0)} p95=${pct(lat, .95).toFixed(0)} p99=${pct(lat, .99).toFixed(0)} max=${Math.max(...lat).toFixed(0)}\nstatus codes: ${JSON.stringify(codes)}`);
  const pass = bad === 0 && pct(lat, .95) <= maxP95; console.log(pass ? 'LOAD TEST: PASS' : `LOAD TEST: FAIL (errors=${bad}, p95 limit ${maxP95}ms)`); process.exit(pass ? 0 : 1);
})();
