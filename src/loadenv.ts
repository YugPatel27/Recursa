import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Tiny .env parser (no dependency). Supports KEY=VALUE, quotes, comments, blank lines. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || raw.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

/** Loads .env then .env.local from `dir`. Real environment variables always win; empty values are skipped. */
export function loadEnvFiles(dir: string, base: NodeJS.ProcessEnv = process.env): { env: Record<string, string | undefined>; loaded: string[] } {
  const env: Record<string, string | undefined> = { ...base }; const loaded: string[] = [];
  for (const f of ['.env', '.env.local']) {
    const p = path.join(dir, f); if (!existsSync(p)) continue;
    loaded.push(f);
    for (const [k, v] of Object.entries(parseEnv(readFileSync(p, 'utf8')))) if (v !== '' && base[k] === undefined) env[k] = v;
  }
  return { env, loaded };
}
