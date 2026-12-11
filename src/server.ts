/** Local dev server. Serves public/ and /api/* through the SAME handlers Vercel runs, with the same headers from vercel.json. */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { exec } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { handleClarify, handleHealth, handleResearch, handleCode } from './handlers';
import { loadEnvFiles } from './loadenv';
import { buildDeps } from './config';
import { Deps } from './types';

const ROOT = path.resolve(__dirname, '..'), PUBLIC = path.join(ROOT, 'public');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

function vercelHeaders(): Record<string, string> {
  try {
    const v = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    const rule = (v.headers ?? []).find((h: any) => h.source === '/(.*)');
    return Object.fromEntries((rule?.headers ?? []).map((h: any) => [h.key.toLowerCase(), h.value]));
  } catch { return {}; }
}

async function nodeBody(req: http.IncomingMessage, cap: number): Promise<Buffer> {
  const chunks: Buffer[] = []; let n = 0;
  for await (const c of req) { n += (c as Buffer).length; if (n > cap) throw Object.assign(new Error('too large'), { status: 413 }); chunks.push(c as Buffer); }
  return Buffer.concat(chunks);
}

export function createServer(env: Record<string, string | undefined> = process.env, deps?: Deps, codeLLM?: Deps['llm']): http.Server {
  const base = vercelHeaders();
  return http.createServer(async (req, res) => {
    let response: Response;
    try {
      const url = new URL(req.url ?? '/', 'http://localhost'); const method = req.method ?? 'GET';
      if (url.pathname.startsWith('/api/')) {
        const route = url.pathname.slice(5).replace(/\/$/, '');
        const body = method === 'GET' || method === 'HEAD' ? undefined : new Uint8Array(await nodeBody(req, 1_000_000));
        const request = new Request('http://localhost' + (req.url ?? '/'), { method, headers: req.headers as Record<string, string>, body });
        if (route === 'health' && method === 'GET') response = handleHealth(env);
        else if (route === 'clarify' && method === 'POST') response = await handleClarify(request, env);
        else if (route === 'research' && method === 'POST') response = await handleResearch(request, env, deps);
        else if (route === 'code' && method === 'POST') response = await handleCode(request, env, codeLLM);
        else if (['health', 'clarify', 'research', 'code'].includes(route)) response = Response.json({ error: 'method not allowed' }, { status: 405 });
        else response = Response.json({ error: 'not found' }, { status: 404 });
      } else {
        const rel = url.pathname === '/' ? '/index.html' : url.pathname;
        const file = path.normalize(path.join(PUBLIC, rel));
        if (!file.startsWith(PUBLIC + path.sep)) response = new Response('not found', { status: 404 });
        else response = await readFile(file).then(
          b => new Response(b, { headers: { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' } }),
          () => new Response('not found', { status: 404 }));
      }
    } catch (e: any) {
      response = Response.json({ error: e?.status === 413 ? 'request body too large' : 'internal error' }, { status: e?.status ?? 500 });
    }
    const headers: Record<string, string> = { ...base, ...Object.fromEntries(response.headers) };
    if (req.url?.startsWith('/api/')) headers['cache-control'] = 'no-store';
    res.writeHead(response.status, headers);
    res.end(Buffer.from(await response.arrayBuffer()));
  });
}

function listen(server: http.Server, port: number, host: string, tries = 10): Promise<number> {
  return new Promise((resolve, reject) => {
    const attempt = (p: number, left: number) => {
      const onError = (e: NodeJS.ErrnoException) => { server.off('listening', onListening); if (e.code === 'EADDRINUSE' && left > 0 && port !== 0) attempt(p + 1, left - 1); else reject(e); };
      const onListening = () => { server.off('error', onError); resolve((server.address() as AddressInfo).port); };
      server.once('error', onError); server.once('listening', onListening); server.listen(p, host);
    };
    attempt(port, tries);
  });
}

const argValue = (argv: string[], name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };

/** Starts the dev server. Flags: --offline (no internet, demo corpus) · --open (open the browser) · --port N */
export async function start(argv: string[] = process.argv.slice(2), baseEnv: NodeJS.ProcessEnv = process.env, projectDir = ROOT) {
  const offline = argv.includes('--offline');
  const { env, loaded } = loadEnvFiles(projectDir, baseEnv);
  if (offline) env.RECURSA_MODE = 'offline';
  const deps = offline ? buildDeps(env, { offline: true }) : undefined;
  const wanted = Number(argValue(argv, '--port') ?? env.PORT ?? 3000);
  const server = createServer(env, deps);
  const port = await listen(server, Number.isFinite(wanted) ? wanted : 3000, '127.0.0.1');   // loopback only: not exposed to your network
  const url = `http://127.0.0.1:${port}`;
  if (argv.includes('--open')) {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => { /* if no browser is available, the printed URL still works */ });
  }
  return { server, port, url, offline, loaded, env };
}

if (require.main === module) {
  start().then(({ port, url, offline, loaded, env, server }) => {
    const wanted = Number(argValue(process.argv.slice(2), '--port') ?? env.PORT ?? 3000);
    console.log('\n  🔁 RECURSA is running');
    console.log(`  ➜  Open: ${url}`);
    if (port !== wanted) console.log(`     (port ${wanted} was busy, using ${port})`);
    console.log(`  Mode:    ${offline ? 'OFFLINE demo: no internet used; knows only "vector databases for RAG"' : 'LIVE: Wikipedia, Hacker News, arXiv (free, no keys)'}`);
    console.log(`  LLM:     ${env.LLM_PROVIDER && env.LLM_PROVIDER !== 'none' ? env.LLM_PROVIDER : 'none (extractive mode: free, no setup)'}`);
    if (loaded.length) console.log(`  Env:     loaded ${loaded.join(', ')}`);
    if (env.ACCESS_KEY) console.log('  Access:  ACCESS_KEY is set: enter it in the page under "Access key"');
    console.log(offline ? '  Tip:     drop --offline (npm run dev) to research any topic.' : '  Tip:     no internet? run  npm run dev:offline');
    console.log('  Stop:    Ctrl+C\n');
    process.on('SIGINT', () => { server.close(); process.exit(0); });
  }).catch(e => { console.error(e?.code === 'EADDRINUSE' ? 'No free port found. Use: npm run dev -- --port 4000' : e); process.exit(1); });
}
