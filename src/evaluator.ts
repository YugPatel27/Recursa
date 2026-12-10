import { Finding, Source, Weights } from './types';
import { PROFILES, WEIGHT_KEYS } from './contract';

const STOP = new Set(['the', 'and', 'for', 'with', 'what', 'how', 'why', 'are', 'was', 'vs', 'about', 'into', 'from', 'that', 'this', 'its', 'has', 'have', 'can', 'not']);
export function tokens(s: string): Set<string> {
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/)
    .filter(w => w.length >= 3 && !STOP.has(w)).map(w => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w)));
}
const host = (u: string) => { try { return new URL(u).hostname; } catch { return ''; } };

export function authority(s: Source): number {
  const h = host(s.url);
  if (/\.(gov|edu)$/.test(h) || /\.(gov|edu)\./.test(h)) return 0.9;
  if (h.endsWith('arxiv.org')) return 0.85;
  if (h.endsWith('wikipedia.org')) return 0.75;
  if (h.endsWith('github.com')) return 0.6;
  if (h === 'news.ycombinator.com') return 0.45;
  return 0.5;
}
export function freshness(date: string | undefined, now: number): number {
  const t = date ? Date.parse(date) : NaN;
  if (isNaN(t) || t > now + 864e5) return 0.5;   // unknown or future-dated (untrustworthy) → neutral
  return Math.max(0, Math.exp(-Math.max(0, now - t) / (365.25 * 864e5) / 3));
}
export function passesRecency(s: Source, years: number | null, now: number): boolean {
  if (!years || !s.date) return true;
  const t = Date.parse(s.date);
  return isNaN(t) || now - t <= years * 365.25 * 864e5;
}
export const jaccard = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let i = 0; for (const x of a) if (b.has(x)) i++;
  return i / (a.size + b.size - i);
};

export const WEIGHTS: Weights = PROFILES.balanced;

/** score = weighted relevance + authority + freshness + agreement + uniqueness. Returns a new list, best first. */
export function rank(findings: Finding[], goal: string, now: number, weights: Weights = WEIGHTS): Finding[] {
  const g = tokens(goal);
  const tt = findings.map(f => tokens(f.title));
  const st = findings.map(f => tokens(`${f.title} ${f.snippet}`));
  return findings.map((f, i) => {
    const rel = g.size ? [...g].filter(x => st[i].has(x)).length / g.size : 0;
    let agree = 0, maxSim = 0;
    findings.forEach((o, j) => {
      if (i === j) return;
      const shared = [...tt[i]].filter(x => tt[j].has(x)).length;
      if (shared >= 2 && (o.provider !== f.provider || host(o.url) !== host(f.url))) agree++;
      maxSim = Math.max(maxSim, jaccard(st[i], st[j]));
    });
    const signals = { relevance: rel, authority: authority(f), freshness: freshness(f.date, now),
      agreement: Math.min(1, agree / 2), uniqueness: 1 - maxSim };
    const score = WEIGHT_KEYS.reduce((a, k) => a + weights[k] * signals[k], 0);
    return { ...f, signals, score };
  }).sort((a, b) => b.score - a.score);
}

export const informationGain = (added: number, fetched: number) => (fetched > 0 ? added / fetched : 0);

export const NEAR_DUPLICATE = 0.8;
/** Drops results whose text is a near-copy of a better-ranked one (same story on a different URL). Input must be sorted best-first. */
export function diversify(ranked: Finding[], maxSim = NEAR_DUPLICATE): { kept: Finding[]; dropped: number } {
  const kept: Finding[] = []; const sets: Set<string>[] = [];
  for (const f of ranked) {
    const t = tokens(`${f.title} ${f.snippet}`);
    if (sets.some(k => jaccard(k, t) >= maxSim)) continue;
    kept.push(f); sets.push(t);
  }
  return { kept, dropped: ranked.length - kept.length };
}
