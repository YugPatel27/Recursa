import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createServer } from '../src/server';
import { VERSION } from '../src/version';
import { MockSearch } from '../src/mock';
import { fixedNow, multiTopicCorpus, noSleep } from './fixtures';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');
const vercel = JSON.parse(read('vercel.json'));
const apiFiles = readdirSync(path.join(ROOT, 'api')).filter(f => f.endsWith('.ts') && !f.startsWith('_'));

test('vercel.json: valid, every API function configured within Hobby-safe limits', () => {
  for (const f of apiFiles) { const cfg = vercel.functions?.[`api/${f}`]; assert.ok(cfg, `api/${f} missing from vercel.json functions`); assert.ok(cfg.maxDuration >= 1 && cfg.maxDuration <= 60, `${f} maxDuration`); }
  for (const key of Object.keys(vercel.functions)) assert.ok(existsSync(path.join(ROOT, key)), `${key} configured but missing`);
});

test('vercel.json: strict security headers (no unsafe-inline / unsafe-eval, no framing, nosniff)', () => {
  const h = Object.fromEntries(vercel.headers.find((x: any) => x.source === '/(.*)').headers.map((x: any) => [x.key, x.value]));
  assert.match(h['Content-Security-Policy'], /default-src 'self'/); assert.match(h['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.doesNotMatch(h['Content-Security-Policy'], /unsafe-inline|unsafe-eval|\*/);
  assert.equal(h['X-Content-Type-Options'], 'nosniff'); assert.equal(h['X-Frame-Options'], 'DENY');
  assert.ok(vercel.headers.some((x: any) => x.source === '/api/(.*)' && x.headers.some((y: any) => y.key === 'Cache-Control' && /no-store/.test(y.value))));
});

test('API files are thin Web-standard handlers (GET/POST exports) that only import src/handlers', () => {
  assert.ok(apiFiles.length >= 3);
  for (const f of apiFiles) {
    const src = read(`api/${f}`);
    assert.match(src, /export async function (GET|POST)\(/, f);
    assert.deepEqual([...src.matchAll(/from '([^']+)'/g)].map(m => m[1]), ['../src/handlers'], f);
  }
});

test('serverless-safety: nothing reachable from api/ touches fs, readline, child_process or the CLI/server', () => {
  const seen = new Set<string>(); const stack = apiFiles.map(f => path.join(ROOT, 'api', f));
  while (stack.length) {
    const file = stack.pop()!; if (seen.has(file)) continue; seen.add(file);
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:from|require\()\s*'([^']+)'/g)) {
      const spec = m[1];
      assert.ok(!/^(node:)?(fs|fs\/promises|readline|readline\/promises|child_process|net|http|https|worker_threads)$/.test(spec), `${path.relative(ROOT, file)} imports ${spec}`);
      if (spec.startsWith('.')) { const target = path.resolve(path.dirname(file), spec) + '.ts'; assert.ok(!/(cli|server)\.ts$/.test(target), `${path.relative(ROOT, file)} reaches ${target}`); stack.push(target); }
    }
  }
  assert.ok(seen.size >= 10, 'import graph should cover the engine');
});

test('package.json: zero runtime dependencies, version in sync, engines declared', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(pkg.dependencies ?? {}, {}); assert.equal(pkg.version, VERSION); assert.match(pkg.engines.node, />=20/);
});

test('.env.example contains no secrets and every secret-looking variable is empty', () => {
  for (const line of read('.env.example').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/); if (!m) continue;
    if (/KEY|TOKEN|SECRET|PASSWORD/.test(m[1])) assert.equal(m[2].trim(), '', `${m[1]} must be empty in the template`);
  }
});

test('frontend files: no inline scripts/styles/handlers, no third-party origins (CSP-clean & privacy-clean)', () => {
  const html = read('public/index.html');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'inline <script>'); assert.doesNotMatch(html, /\sstyle\s*=/i, 'inline style attr');
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'inline event handler'); assert.doesNotMatch(html, /<style/i);
  for (const f of ['index.html', 'app.js', 'md.js', 'style.css']) {
    const src = read(`public/${f}`); assert.doesNotMatch(src, /https?:\/\/(?!localhost)/, `${f} references a third-party origin`);
    assert.doesNotMatch(src, /\beval\(|new Function\(|document\.write\(/, f);
  }
  for (const ref of ['/style.css', '/md.js', '/app.js']) { assert.ok(html.includes(ref), ref); assert.ok(existsSync(path.join(ROOT, 'public', ref)), ref); }
  assert.doesNotMatch(read('public/app.js'), /localStorage|sessionStorage|document\.cookie/, 'the access key must never be persisted');
});

test('server mirrors Vercel: static assets, headers from vercel.json, health, 404/405, path traversal blocked', async () => {
  const server = createServer({ RATE_LIMIT_PER_MIN: '0' }, { llm: null, providers: [new MockSearch(multiTopicCorpus())], now: fixedNow, sleep: noSleep });
  await new Promise<void>(r => server.listen(0, r)); const port = (server.address() as AddressInfo).port, base = `http://127.0.0.1:${port}`;
  try {
    const home = await fetch(base + '/'); assert.equal(home.status, 200); assert.match(home.headers.get('content-type')!, /text\/html/);
    assert.match(home.headers.get('content-security-policy')!, /script-src 'self'/); assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.match((await fetch(base + '/app.js')).headers.get('content-type')!, /javascript/);
    assert.match((await fetch(base + '/style.css')).headers.get('content-type')!, /css/);
    const health: any = await (await fetch(base + '/api/health')).json(); assert.equal(health.ok, true); assert.equal(health.version, VERSION); assert.equal(health.llm, 'none');
    assert.ok(!JSON.stringify(health).match(/key|secret|token/i) || health.accessProtected === false, 'health must not leak secrets');
    assert.equal((await fetch(base + '/api/nope')).status, 404); assert.equal((await fetch(base + '/api/research')).status, 405);
    assert.equal((await fetch(base + '/api/health', { method: 'POST' })).status, 405); assert.equal((await fetch(base + '/missing.html')).status, 404);
    assert.equal((await fetch(base + '/api/health')).headers.get('cache-control'), 'no-store');
    for (const p of ['/..%2fpackage.json', '/%2e%2e/package.json', '/..%5cpackage.json', '/../../etc/passwd']) {
      const status = await new Promise<number>((res, rej) => http.get({ host: '127.0.0.1', port, path: p }, r => { r.resume(); res(r.statusCode!); }).on('error', rej));
      assert.equal(status, 404, `traversal via ${p}`);
    }
    const gated = createServer({ ACCESS_KEY: 'k' }); await new Promise<void>(r => gated.listen(0, r));
    const gb = `http://127.0.0.1:${(gated.address() as AddressInfo).port}`;
    assert.equal((await fetch(gb + '/api/clarify', { method: 'POST', body: '{"question":"x"}' })).status, 401);
    assert.equal((await fetch(gb + '/api/health')).status, 200, 'health stays open for uptime checks');
    gated.close();
  } finally { server.close(); }
});
