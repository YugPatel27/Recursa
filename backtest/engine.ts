import { Contract, Weights } from '../src/types';
import { research } from '../src/agent';
import { rank } from '../src/evaluator';
import { MockSearch } from '../src/mock';
import { PROFILES, WEIGHT_KEYS, checkCompliance, defaultContract } from '../src/contract';
import { Case, CASES, loadFixtureCases } from './dataset';
import { Finding } from '../src/types';

// ---------- metrics ----------
export const dcg = (rels: number[], k: number) => rels.slice(0, k).reduce((a, r, i) => a + (2 ** r - 1) / Math.log2(i + 2), 0);
export const ndcgAtK = (ranked: number[], all: number[], k: number) => { const ideal = dcg([...all].sort((a, b) => b - a), k); return ideal === 0 ? 0 : dcg(ranked, k) / ideal; };
export const precisionAtK = (ranked: number[], k: number, thr = 2) => ranked.slice(0, k).filter(r => r >= thr).length / k;
export const recallAtK = (ranked: number[], all: number[], k: number, thr = 2) => { const tot = all.filter(r => r >= thr).length; return tot ? ranked.slice(0, k).filter(r => r >= thr).length / tot : 0; };
export const mrr = (ranked: number[], thr = 2) => { const i = ranked.findIndex(r => r >= thr); return i < 0 ? 0 : 1 / (i + 1); };

export interface Metrics { ndcg3: number; p3: number; recall5: number; mrr: number }
export interface E2E extends Metrics { factCoverage: number; verified: boolean; complianceIssues: number; searches: number; depth: number }

const uniqueDocs = (c: Case) => { const seen = new Set<string>(); return c.docs.filter(x => !seen.has(x.url) && !!seen.add(x.url)); };
const relOf = (c: Case) => new Map(c.docs.map(x => [x.url, x.rel]));
const metrics = (ranked: number[], all: number[]): Metrics => ({ ndcg3: ndcgAtK(ranked, all, 3), p3: precisionAtK(ranked, 3), recall5: recallAtK(ranked, all, 5), mrr: mrr(ranked) });
export const mean = <T extends object>(xs: T[]): T => Object.fromEntries(Object.keys(xs[0]).map(k => [k, xs.reduce((a, x) => a + Number((x as any)[k]), 0) / xs.length])) as T;

/** Layer 1: ranking formula only, over each case's full candidate set, evaluated AS OF the case date (time-travel). Fast. */
export function rankingBacktest(c: Case, w: Weights): Metrics {
  const asOf = Date.parse(c.asOf), rel = relOf(c);
  const f = uniqueDocs(c).map((s): Finding => ({ ...s, query: c.question, depth: 0, score: 0 }));
  const ranked = rank(f, c.question, asOf, w).map(x => rel.get(x.url) ?? 0);
  return metrics(ranked, uniqueDocs(c).map(x => x.rel));
}

/** Layer 2: the whole agent (planning, search, recursion, dedupe, synthesis, verification) on the same case. */
export async function endToEnd(c: Case, w: Weights): Promise<E2E> {
  const asOf = Date.parse(c.asOf), rel = relOf(c);
  const contract: Contract = { ...defaultContract(c.question), sources: ['mock'], weights: w, length: 'long', limits: { maxDepth: 2, maxSeconds: 20, maxSearches: 12 } };
  const r = await research(c.question, contract, { llm: null, providers: [new MockSearch(c.docs)], now: () => asOf, sleep: async () => {} });
  const m = metrics(r.findings.map(f => rel.get(f.url) ?? 0), uniqueDocs(c).map(x => x.rel));
  const out = r.output.toLowerCase();
  return { ...m, factCoverage: c.facts.length ? c.facts.filter(f => out.includes(f.toLowerCase())).length / c.facts.length : 1,
    verified: r.verification.ok, complianceIssues: checkCompliance(r.output, contract).length, searches: r.stats.searches, depth: r.stats.depth };
}

export const allCases = (): Case[] => [...CASES, ...loadFixtureCases()];

export async function compareProfiles(cases: Case[] = allCases()) {
  const rows: Record<string, { ranking: Metrics; e2e: E2E }> = {};
  for (const [name, w] of Object.entries(PROFILES)) {
    const e2e = await Promise.all(cases.map(c => endToEnd(c, w)));
    rows[name] = { ranking: mean(cases.map(c => rankingBacktest(c, w))), e2e: { ...mean(e2e), verified: e2e.every(x => x.verified) } as E2E };
  }
  return rows;
}

// ---------- weight search with leave-one-case-out cross-validation ----------
export function* simplex(step = 0.1): Generator<Weights> {
  const n = Math.round(1 / step);
  for (let a = 0; a <= n; a++) for (let b = 0; a + b <= n; b++) for (let c = 0; a + b + c <= n; c++) for (let d = 0; a + b + c + d <= n; d++) {
    const e = n - a - b - c - d; const v = [a, b, c, d, e].map(x => x * step);
    yield Object.fromEntries(WEIGHT_KEYS.map((k, i) => [k, v[i]])) as unknown as Weights;
  }
}
const l1 = (a: Weights, b: Weights) => WEIGHT_KEYS.reduce((s, k) => s + Math.abs(a[k] - b[k]), 0);

export function optimize(cases: Case[], step = 0.1): { weights: Weights; score: number } {
  let best: { weights: Weights; score: number } | null = null;
  for (const w of simplex(step)) {
    const score = cases.reduce((a, c) => a + rankingBacktest(c, w).ndcg3, 0) / cases.length;
    // ties are broken toward the balanced default, so we only move away from it when the data clearly says so
    if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) <= 1e-9 && l1(w, PROFILES.balanced) < l1(best.weights, PROFILES.balanced))) best = { weights: w, score };
  }
  return best!;
}

export function leaveOneOut(cases: Case[], step = 0.1) {
  const folds = cases.map((held, i) => {
    const train = cases.filter((_, j) => j !== i), fit = optimize(train, step);
    return { held: held.id, weights: fit.weights, trainNdcg: fit.score,
      optimizedHeldOut: rankingBacktest(held, fit.weights).ndcg3, balancedHeldOut: rankingBacktest(held, PROFILES.balanced).ndcg3 };
  });
  const avg = (f: (x: typeof folds[number]) => number) => folds.reduce((a, x) => a + f(x), 0) / folds.length;
  return { folds, optimizedHeldOut: avg(x => x.optimizedHeldOut), balancedHeldOut: avg(x => x.balancedHeldOut), trainNdcg: avg(x => x.trainNdcg) };
}
