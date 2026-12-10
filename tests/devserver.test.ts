import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { start } from '../src/server';
import { loadEnvFiles, parseEnv } from '../src/loadenv';

test('parseEnv handles comments, quotes, export, inline comments and blanks', () => {
  assert.deepEqual(parseEnv('# c\n\nA=1\nexport B="two words"\nC=\'x\'\nD=val # note\nbad line\nE=\n'), { A: '1', B: 'two words', C: 'x', D: 'val', E: '' });
});

test('loadEnvFiles: .env.local overrides .env, real env vars always win, empty values skipped', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'env-'));
  writeFileSync(path.join(dir, '.env'), 'A=from_env\nB=from_env\nEMPTY=\nKEEP=1\n'); writeFileSync(path.join(dir, '.env.local'), 'A=from_local\n');
  const { env, loaded } = loadEnvFiles(dir, { B: 'real' } as any);
  assert.deepEqual(loaded, ['.env', '.env.local']); assert.equal(env.A, 'from_local', '.env.local overrides .env');
  assert.equal(env.B, 'real'); assert.equal(env.EMPTY, undefined); assert.equal(env.KEEP, '1');
});

test('npm run dev:offline: starts on loopback, reports offline mode, and answers a question with NO internet', async () => {
  const r = await start(['--offline', '--port', '0'], { RATE_LIMIT_PER_MIN: '0' } as any);
  try {
    const health: any = await (await fetch(`${r.url}/api/health`)).json(); assert.equal(health.mode, 'offline'); assert.equal(r.offline, true);
    assert.equal((r.server.address() as net.AddressInfo).address, '127.0.0.1', 'dev server must not listen on the network');
    const clar: any = await (await fetch(`${r.url}/api/clarify`, { method: 'POST', body: JSON.stringify({ question: 'vector databases for RAG' }) })).json();
    assert.ok(clar.questions.length > 0);
    const { defaultContract } = await import('../src/contract');
    const res: any = await (await fetch(`${r.url}/api/research`, { method: 'POST', body: JSON.stringify({ contract: defaultContract('vector databases for RAG') }) })).json();
    assert.ok(res.findings.length >= 3 && res.verification.ok, 'offline demo should produce a verified report');
    assert.ok(res.events.some((e: any) => e.kind === 'sources_fallback'), 'default sources are transparently mapped to the offline corpus');
  } finally { r.server.close(); }
});

test('live mode is the default (no demo corpus) and reports mode=live', async () => {
  const r = await start(['--port', '0'], {} as any);
  try { assert.equal(((await (await fetch(`${r.url}/api/health`)).json()) as any).mode, 'live'); assert.equal(r.offline, false); } finally { r.server.close(); }
});

test('busy port: falls back to the next free port instead of crashing', async () => {
  const blocker = net.createServer(); await new Promise<void>(res => blocker.listen(0, '127.0.0.1', res));
  const busy = (blocker.address() as net.AddressInfo).port;
  const r = await start(['--offline', '--port', String(busy)], {} as any);
  try { assert.ok(r.port > busy && r.port <= busy + 10, `got ${r.port}`); assert.equal((await fetch(`${r.url}/`)).status, 200); } finally { r.server.close(); blocker.close(); }
});
