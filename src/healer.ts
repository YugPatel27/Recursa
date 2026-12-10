import { LLM } from './types';

export interface HealCtx {
  emit: (kind: string, detail: string) => void;
  sleep: (ms: number) => Promise<void>;
}

/** Retry with exponential backoff + jitter. Errors with `fatal: true` (e.g. HTTP 404) are not retried. */
export async function withRetry<T>(
  fn: () => Promise<T>,
  o: HealCtx & { label: string; retries?: number; baseMs?: number },
): Promise<T> {
  const retries = o.retries ?? 2; const base = o.baseMs ?? 500; let last: unknown;
  for (let i = 0; i <= retries; i++) {
    try { return await fn(); } catch (e: any) {
      last = e;
      if (e?.fatal || i === retries) break;
      const wait = base * 2 ** i + Math.floor(Math.random() * (base / 2));
      o.emit('retry', `${o.label}: ${e?.message ?? e} (attempt ${i + 1}/${retries + 1}, waiting ${wait}ms)`);
      await o.sleep(wait);
    }
  }
  throw last;
}

/** Stops calling a failing dependency; lets one probe through after the cooldown. */
export class CircuitBreaker {
  private fails = 0; private openedAt = 0;
  constructor(private threshold = 3, private cooldownMs = 60_000, private now: () => number = Date.now) {}
  isOpen(): boolean {
    if (this.fails < this.threshold) return false;
    if (this.now() - this.openedAt >= this.cooldownMs) { this.fails = this.threshold - 1; return false; }
    return true;
  }
  success() { this.fails = 0; }
  failure() { this.fails++; if (this.fails >= this.threshold) this.openedAt = this.now(); }
}

export function extractJson(text: string): unknown {
  const t = text.trim();
  const tries = [t, t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()];
  const o = t.indexOf('{'), c = t.lastIndexOf('}'), a = t.indexOf('['), b = t.lastIndexOf(']');
  if (o !== -1 && c > o) tries.push(t.slice(o, c + 1));
  if (a !== -1 && b > a) tries.push(t.slice(a, b + 1));
  for (const s of tries) { try { return JSON.parse(s); } catch { /* try next */ } }
  return undefined;
}

/** Ask the LLM for JSON; on invalid output re-prompt with the error (schema repair). Returns null if it never succeeds. */
export async function askJson<T>(
  llm: LLM, prompt: string, validate: (x: unknown) => T | null, ctx: HealCtx, tries = 3,
): Promise<T | null> {
  let p = prompt;
  for (let i = 0; i < tries; i++) {
    let text: string;
    try { text = await withRetry(() => llm.complete(p, { json: true }), { label: 'llm', retries: 1, baseMs: 300, ...ctx }); }
    catch (e: any) { ctx.emit('llm_error', String(e?.message ?? e)); return null; }
    const v = validate(extractJson(text));
    if (v !== null) return v;
    ctx.emit('json_repair', `invalid JSON from LLM (attempt ${i + 1}/${tries})`);
    p = `${prompt}\n\nYour previous reply was not valid JSON of the required shape. Reply with ONLY the JSON.\nPrevious reply: ${text.slice(0, 400)}`;
  }
  return null;
}
