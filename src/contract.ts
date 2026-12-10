import { Citations, Contract, Format, Length, Limits, OnConflict, Weights } from './types';

export const FORMATS: Format[] = ['markdown', 'table', 'bullets', 'json'];
export const LENGTHS: Length[] = ['short', 'medium', 'long'];
export const CITATIONS: Citations[] = ['inline', 'footnotes'];
export const CONFLICT_RULES: OnConflict[] = ['show_both', 'prefer_newest', 'prefer_authoritative', 'ask'];
export const KNOWN_SOURCES = ['wikipedia', 'hackernews', 'arxiv', 'mock'];
export const LENGTH_ITEMS: Record<Length, number> = { short: 5, medium: 10, long: 20 };
export const MAX_GOAL = 300, MAX_AUDIENCE = 60;
/** Reports with zero sources say so explicitly; there is nothing to cite, so citation rules don't apply. */
export const NO_SOURCES = 'No sources were found for this question.';

export const PRESETS: Record<string, Limits> = {
  quick: { maxDepth: 1, maxSeconds: 10, maxSearches: 6 },
  balanced: { maxDepth: 2, maxSeconds: 20, maxSearches: 10 },
  deep: { maxDepth: 3, maxSeconds: 25, maxSearches: 12 },
};
/** Hard caps keep a public free-tier deployment inside serverless time limits. */
export const HARD_CAPS: Limits = PRESETS.deep;

// ---------- ranking formula ----------
export const WEIGHT_KEYS = ['relevance', 'authority', 'freshness', 'agreement', 'uniqueness'] as const;
export const PROFILES: Record<string, Weights> = {
  balanced: { relevance: 0.35, authority: 0.25, freshness: 0.2, agreement: 0.15, uniqueness: 0.05 },
  relevance_first: { relevance: 0.6, authority: 0.15, freshness: 0.1, agreement: 0.1, uniqueness: 0.05 },
  authority_first: { relevance: 0.25, authority: 0.5, freshness: 0.1, agreement: 0.1, uniqueness: 0.05 },
  recency_first: { relevance: 0.3, authority: 0.15, freshness: 0.45, agreement: 0.05, uniqueness: 0.05 },
};
const SUM_TOLERANCE = 0.01;

export type WeightsResult = { ok: true; weights: Weights } | { ok: false; error: string };

/** Strict validation: all five keys, each a finite number in [0,1], total within 1 ± 0.01 (then normalised to exactly 1). */
export function validateWeights(w: unknown): WeightsResult {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return { ok: false, error: 'weights must be an object' };
  const o = w as Record<string, unknown>; let sum = 0;
  for (const k of WEIGHT_KEYS) {
    if (!(k in o)) return { ok: false, error: `missing weight: ${k}` };
    const v = o[k];
    if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > 1) return { ok: false, error: `weight "${k}" must be a number between 0 and 1` };
    sum += v;
  }
  const extra = Object.keys(o).filter(k => !(WEIGHT_KEYS as readonly string[]).includes(k));
  if (extra.length) return { ok: false, error: `unknown weight(s): ${extra.join(', ')}` };
  if (Math.abs(sum - 1) > SUM_TOLERANCE) return { ok: false, error: `weights must sum to 1 (yours sum to ${sum.toFixed(2)})` };
  return { ok: true, weights: Object.fromEntries(WEIGHT_KEYS.map(k => [k, (o[k] as number) / sum])) as unknown as Weights };
}

/** Accepts "0.4,0.3,0.2,0.1,0", percentages "40,30,20,10,0", or "relevance=0.4,authority=0.3,...". */
export function parseWeights(text: string): WeightsResult {
  const parts = text.trim().split(/[,;\s]+/).filter(Boolean);
  if (!parts.length) return { ok: false, error: 'enter 5 numbers: relevance, authority, freshness, agreement, uniqueness' };
  const obj: Record<string, number> = {};
  if (parts.every(p => p.includes('='))) {
    for (const p of parts) { const [k, v] = p.split('='); obj[k.trim().toLowerCase()] = Number(v); }
  } else {
    if (parts.length !== 5) return { ok: false, error: `expected 5 numbers (relevance, authority, freshness, agreement, uniqueness), got ${parts.length}` };
    const nums = parts.map(Number);
    if (nums.some(n => !isFinite(n))) return { ok: false, error: 'all weights must be numbers' };
    const total = nums.reduce((a, b) => a + b, 0);
    const scale = Math.abs(total - 100) <= 1 ? 100 : 1; // percentages
    WEIGHT_KEYS.forEach((k, i) => { obj[k] = nums[i] / scale; });
  }
  return validateWeights(obj);
}

export const formulaText = (w: Weights) =>
  'score = ' + WEIGHT_KEYS.map(k => `${(+w[k].toFixed(3))}·${k}`).join(' + ');

export function clampLimits(l: Partial<Limits> = {}, caps: Limits = HARD_CAPS): Limits {
  const n = (v: unknown, d: number, cap: number, min: number) =>
    typeof v === 'number' && isFinite(v) ? Math.max(min, Math.min(cap, Math.floor(v))) : Math.min(d, cap);
  const b = PRESETS.balanced;
  return {
    maxDepth: n(l?.maxDepth, b.maxDepth, caps.maxDepth, 0),
    maxSeconds: n(l?.maxSeconds, b.maxSeconds, caps.maxSeconds, 1),
    maxSearches: n(l?.maxSearches, b.maxSearches, caps.maxSearches, 1),
  };
}

export const cleanText = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

export function defaultContract(goal: string): Contract {
  return {
    goal, audience: 'general', format: 'markdown', length: 'medium', citations: 'inline',
    sources: ['wikipedia', 'hackernews', 'arxiv'], recencyYears: null, onConflict: 'show_both',
    weights: { ...PROFILES.balanced }, limits: { ...PRESETS.balanced }, confirmed: true,
  };
}

export type ValidationResult = { ok: true; contract: Contract } | { ok: false; errors: string[] };

export function validateContract(x: unknown): ValidationResult {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { ok: false, errors: ['contract must be an object'] };
  const o = x as Record<string, any>;
  const errors: string[] = [];
  const oneOf = (k: string, allowed: readonly string[]) => { if (!allowed.includes(o[k])) errors.push(`${k} must be one of: ${allowed.join(', ')}`); };
  const goal = typeof o.goal === 'string' ? cleanText(o.goal) : '';
  const audience = typeof o.audience === 'string' ? cleanText(o.audience) : '';
  if (!goal) errors.push('goal is required'); else if (goal.length > MAX_GOAL) errors.push(`goal must be at most ${MAX_GOAL} characters`);
  if (!audience) errors.push('audience is required'); else if (audience.length > MAX_AUDIENCE) errors.push(`audience must be at most ${MAX_AUDIENCE} characters`);
  oneOf('format', FORMATS); oneOf('length', LENGTHS); oneOf('citations', CITATIONS); oneOf('onConflict', CONFLICT_RULES);
  if (!Array.isArray(o.sources) || !o.sources.length || !o.sources.every((s: unknown) => KNOWN_SOURCES.includes(s as string)))
    errors.push(`sources must be a non-empty list from: ${KNOWN_SOURCES.join(', ')}`);
  if (o.recencyYears !== null && !(typeof o.recencyYears === 'number' && o.recencyYears > 0 && o.recencyYears <= 100)) errors.push('recencyYears must be null or a number between 0 and 100');
  let weights: Weights = { ...PROFILES.balanced };
  if (o.weights !== undefined) { const w = validateWeights(o.weights); if (w.ok) weights = w.weights; else errors.push(w.error); }
  if (o.confirmed !== true) errors.push('contract is not confirmed by the user');
  if (errors.length) return { ok: false, errors };
  return { ok: true, contract: { goal, audience, format: o.format, length: o.length, citations: o.citations, sources: [...new Set<string>(o.sources)],
    recencyYears: o.recencyYears, onConflict: o.onConflict, weights, limits: clampLimits(o.limits), confirmed: true } };
}

/** Client-supplied drafts are untrusted: keep only well-formed known fields, drop the rest (they'll simply be re-asked). */
export function sanitizePartial(x: unknown): Partial<Contract> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return {};
  const o = x as Record<string, any>; const p: Partial<Contract> = {};
  const str = (v: unknown, max: number) => (typeof v === 'string' ? cleanText(v).slice(0, max) : '');
  if (str(o.goal, MAX_GOAL)) p.goal = str(o.goal, MAX_GOAL);
  if (str(o.audience, MAX_AUDIENCE)) p.audience = str(o.audience, MAX_AUDIENCE);
  if (FORMATS.includes(o.format)) p.format = o.format;
  if (LENGTHS.includes(o.length)) p.length = o.length;
  if (CITATIONS.includes(o.citations)) p.citations = o.citations;
  if (CONFLICT_RULES.includes(o.onConflict)) p.onConflict = o.onConflict;
  if (Array.isArray(o.sources) && o.sources.length && o.sources.every((s: unknown) => KNOWN_SOURCES.includes(s as string))) p.sources = [...new Set<string>(o.sources)];
  if (o.recencyYears === null || (typeof o.recencyYears === 'number' && o.recencyYears > 0 && o.recencyYears <= 100)) { if (o.recencyYears !== undefined) p.recencyYears = o.recencyYears; }
  if (o.limits && typeof o.limits === 'object') p.limits = clampLimits(o.limits);
  if (o.weights !== undefined) { const w = validateWeights(o.weights); if (w.ok) p.weights = w.weights; }
  if (o.confirmed === true) p.confirmed = true;
  return p;
}

export const LENGTH_ITEMS_MAX = LENGTH_ITEMS.long;

/** Checks a finished report against the Output Contract. Returns a list of problems (empty = compliant). */
export function checkCompliance(output: string, c: Contract): string[] {
  const issues: string[] = [];
  if (c.format === 'json') {
    try { JSON.parse(output); } catch { issues.push('output is not valid JSON'); }
    return issues;
  }
  const empty = output.includes(NO_SOURCES);
  if (empty) { if (c.format === 'markdown' && !/^## Summary/m.test(output)) issues.push('markdown format requires a Summary section'); return issues; }
  if (c.citations === 'footnotes') {
    if (!/\[\^\d+\]/.test(output)) issues.push('no footnote citation markers [^n]');
    if (!/\[\^\d+\]:/.test(output)) issues.push('no footnote definitions [^n]:');
  } else if (!/\[\d+\](?!\()/.test(output)) issues.push('no inline citation markers [n]');
  if (c.format === 'table' && !/\|\s*#\s*\|/.test(output)) issues.push('table format requested but no table found');
  if (c.format === 'markdown' && !/^## Summary/m.test(output)) issues.push('markdown format requires a Summary section');
  return issues;
}
