import { Conflict, Contract, Finding, Question } from './types';
import { CITATIONS, CONFLICT_RULES, FORMATS, KNOWN_SOURCES, LENGTHS, PRESETS, PROFILES, cleanText, formulaText, parseWeights, MAX_AUDIENCE, MAX_GOAL } from './contract';

/**
 * Clarification protocol: deterministic (no LLM, no cost). Asks up to 3 focused questions per turn,
 * skips anything already answered, re-asks rejected answers (with the reason), and finishes with a confirmation step.
 */
interface Field {
  id: string; text: string; options: string[];
  has: (p: Partial<Contract>) => boolean;
  apply: (p: Partial<Contract>, a: string) => boolean;
  explain?: (a: string) => string;
}
const norm = (s: string) => s.trim().toLowerCase();
function pick(a: string, options: string[]): string | null {
  const t = norm(a); const n = Number(t);
  if (/^\d+$/.test(t) && Number.isInteger(n) && n >= 1 && n <= options.length) return options[n - 1];
  return options.find(o => norm(o) === t) ?? null;
}
function enumField(id: string, key: 'format' | 'length' | 'citations' | 'onConflict', text: string, options: string[]): Field {
  return {
    id, text, options, has: p => p[key] !== undefined,
    apply: (p, a) => { const v = pick(a, options); if (!v) return false; (p as any)[key] = v; return true; },
  };
}
const ALL_SOURCES = ['wikipedia', 'hackernews', 'arxiv'];
const AUDIENCES = ['general', 'beginner', 'manager', 'engineer', 'researcher'];
const PROFILE_NAMES = Object.keys(PROFILES);

const FIELDS: Field[] = [
  { id: 'audience', text: 'Who is this for? (pick one or type your own)', options: AUDIENCES,
    has: p => !!p.audience,
    apply: (p, a) => { const v = pick(a, AUDIENCES) ?? cleanText(a); if (!v || v.length > MAX_AUDIENCE) return false; p.audience = v; return true; },
    explain: a => (cleanText(a).length > MAX_AUDIENCE ? `at most ${MAX_AUDIENCE} characters` : 'please answer') },
  enumField('format', 'format', 'Which output format do you want?', FORMATS),
  enumField('length', 'length', 'How long should the report be? (short=5, medium=10, long=20 sources)', LENGTHS),
  enumField('citations', 'citations', 'Which citation style?', CITATIONS),
  { id: 'sources', text: 'Which free sources? (a number, or a comma list like "wikipedia,arxiv")', options: ['all', ...ALL_SOURCES],
    has: p => !!p.sources?.length,
    apply: (p, a) => {
      const v = pick(a, ['all', ...ALL_SOURCES]);
      if (v === 'all') { p.sources = [...ALL_SOURCES]; return true; }
      const list = (v ? [v] : a.split(',').map(norm)).filter(Boolean);
      if (!list.length || !list.every(s => KNOWN_SOURCES.includes(s))) return false;
      p.sources = [...new Set(list)]; return true;
    }, explain: () => `use: ${ALL_SOURCES.join(', ')} or "all"` },
  { id: 'recency', text: 'How recent must sources be? (years; "any" for no limit)', options: ['any', '1', '3', '5'],
    has: p => p.recencyYears !== undefined,
    apply: (p, a) => { const v = pick(a, ['any', '1', '3', '5']) ?? norm(a);
      if (v === 'any') { p.recencyYears = null; return true; }
      const n = Number(v); if (!(n > 0 && n <= 100)) return false; p.recencyYears = n; return true; },
    explain: () => 'enter a number of years between 0 and 100, or "any"' },
  enumField('conflicts', 'onConflict', 'If sources disagree, what should I do?', CONFLICT_RULES),
  { id: 'formula',
    text: `How should sources be ranked? ${formulaText(PROFILES.balanced)} is the "balanced" default. Pick a profile, or type 5 weights that add up to 1, ` +
      'in this order: relevance, authority, freshness, agreement, uniqueness (e.g. 0.4,0.3,0.2,0.1,0 or 40,30,20,10,0).',
    options: PROFILE_NAMES, has: p => !!p.weights,
    apply: (p, a) => {
      const v = pick(a, PROFILE_NAMES); if (v) { p.weights = { ...PROFILES[v] }; return true; }
      const w = parseWeights(a); if (!w.ok) return false; p.weights = w.weights; return true;
    },
    explain: a => { if (pick(a, PROFILE_NAMES)) return ''; const w = parseWeights(a); return w.ok ? '' : w.error; } },
  { id: 'limits', text: 'How thorough? quick=fast, balanced, deep=slowest', options: Object.keys(PRESETS),
    has: p => !!p.limits, apply: (p, a) => { const v = pick(a, Object.keys(PRESETS)); if (!v) return false; p.limits = { ...PRESETS[v] }; return true; } },
];
const FIELD_BY_ID = new Map(FIELDS.map(f => [f.id, f]));

export function summarize(p: Partial<Contract>): string {
  return [
    `goal: ${p.goal}`, `audience: ${p.audience}`, `format: ${p.format}`, `length: ${p.length}`,
    `citations: ${p.citations}`, `sources: ${p.sources?.join(', ')}`,
    `recency: ${p.recencyYears === null ? 'any' : p.recencyYears + ' yr'}`, `on conflict: ${p.onConflict}`,
    `ranking: ${p.weights ? formulaText(p.weights) : '?'}`,
    `limits: depth ${p.limits?.maxDepth}, ${p.limits?.maxSeconds}s, ${p.limits?.maxSearches} searches`,
  ].join('\n');
}

export function nextQuestions(p: Partial<Contract>, max = 3): Question[] {
  if (!p.goal?.trim()) return [{ id: 'goal', text: 'What exactly do you want researched?' }];
  const open = FIELDS.filter(f => !f.has(p)).slice(0, max).map(f => ({ id: f.id, text: f.text, options: f.options }));
  if (open.length) return open;
  if (p.confirmed !== true)
    return [{ id: 'confirm', text: `Please confirm these output standards:\n${summarize(p)}`, options: ['yes', 'no'] }];
  return [];
}

export function applyAnswers(p: Partial<Contract>, answers: Record<string, unknown>): { partial: Partial<Contract>; rejected: string[]; reasons: Record<string, string> } {
  const next: Partial<Contract> = { ...p }; const rejected: string[] = []; const reasons: Record<string, string> = {};
  const reject = (id: string, why: string) => { rejected.push(id); reasons[id] = why; };
  for (const [id, raw] of Object.entries(answers)) {
    if (id === 'confirm') continue;
    if (typeof raw !== 'string' || raw.length > 200) { reject(id, 'answer must be short text'); continue; }
    if (id === 'goal') { const g = cleanText(raw); if (g && g.length <= MAX_GOAL) next.goal = g; else reject(id, g ? `at most ${MAX_GOAL} characters` : 'required'); continue; }
    const f = FIELD_BY_ID.get(id);
    if (!f) { reject(id, 'unknown question'); continue; }
    if (!f.apply(next, raw)) reject(id, f.explain?.(raw) || `choose one of: ${f.options.join(', ')}`);
  }
  if ('confirm' in answers) {
    const v = typeof answers.confirm === 'string' ? norm(answers.confirm) : '';
    if (v === 'yes' || v === 'y' || v === '1') next.confirmed = true;
    else if (v === 'no' || v === 'n' || v === '2') return { partial: { goal: next.goal }, rejected, reasons }; // start over
    else reject('confirm', 'answer yes or no');
  }
  return { partial: next, rejected, reasons };
}

export function isComplete(p: Partial<Contract>): boolean {
  return !!p.goal?.trim() && FIELDS.every(f => f.has(p)) && p.confirmed === true;
}

export function finalize(p: Partial<Contract>): Contract {
  if (!isComplete(p)) throw new Error('contract is incomplete');
  return p as Contract;
}

/** Mid-run decision point: sources disagree. */
export function conflictQuestion(c: Conflict, _ranked: Finding[]): Question {
  return { id: 'conflict', text: `Sources [${c.a}] and [${c.b}] disagree about "${c.topic}". How should I resolve it?`,
    options: ['show_both', 'prefer_newest', 'prefer_authoritative'] };
}
