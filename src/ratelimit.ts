/** Fixed-window limiter. On serverless this is per-instance (best effort), which still blunts bursts and accidental loops. */
export class RateLimiter {
  private m = new Map<string, { t: number; n: number }>();
  constructor(private limit: number, private windowMs = 60_000, private now: () => number = Date.now) {}
  check(key: string): { ok: boolean; retryAfter: number } {
    if (this.limit <= 0) return { ok: true, retryAfter: 0 };
    const t = this.now(); let e = this.m.get(key);
    if (!e || t - e.t >= this.windowMs) { e = { t, n: 0 }; this.m.set(key, e); }
    e.n++;
    if (this.m.size > 5000) for (const [k, v] of this.m) if (t - v.t >= this.windowMs) this.m.delete(k);
    return e.n <= this.limit ? { ok: true, retryAfter: 0 } : { ok: false, retryAfter: Math.max(1, Math.ceil((e.t + this.windowMs - t) / 1000)) };
  }
}
