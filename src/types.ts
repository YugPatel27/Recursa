export type Format = 'markdown' | 'table' | 'bullets' | 'json';
export type Length = 'short' | 'medium' | 'long';
export type Citations = 'inline' | 'footnotes';
export type OnConflict = 'show_both' | 'prefer_newest' | 'prefer_authoritative' | 'ask';

export interface Weights { relevance: number; authority: number; freshness: number; agreement: number; uniqueness: number }
export interface Limits { maxDepth: number; maxSeconds: number; maxSearches: number }

/** The "Output Contract": output standards the user confirmed before research starts. */
export interface Contract {
  goal: string;
  audience: string;
  format: Format;
  length: Length;
  citations: Citations;
  sources: string[];
  recencyYears: number | null;
  onConflict: OnConflict;
  /** Ranking formula: score = Σ weight·signal. Chosen by the user, validated to sum to 1. */
  weights: Weights;
  limits: Limits;
  confirmed: boolean;
}

export interface Question { id: string; text: string; options?: string[] }

export interface Source { title: string; url: string; snippet: string; provider: string; date?: string }
export interface Finding extends Source { query: string; depth: number; score: number; signals?: Record<string, number> }

export interface Conflict { topic: string; a: number; b: number; note: string; preferred?: number }
export interface HealEvent { at: number; kind: string; detail: string }
export interface RunStats { depth: number; searches: number; seconds: number; stopReason: string }

export interface Check { name: string; pass: boolean; severity: 'error' | 'warn'; detail: string }
export interface Verification { ok: boolean; checks: Check[] }

export interface Report {
  asOf: number; verification: Verification; exclude: string[];
  question: string; contract: Contract; output: string;
  findings: Finding[]; conflicts: Conflict[]; events: HealEvent[]; stats: RunStats;
}

export interface LLM { name: string; complete(prompt: string, opts?: { json?: boolean }): Promise<string> }
export interface SearchProvider { name: string; search(query: string, limit: number): Promise<Source[]> }

export interface Deps {
  llm: LLM | null;
  providers: SearchProvider[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Interactive hook used for mid-run decisions (only when contract.onConflict === 'ask'). */
  ask?: (q: Question) => Promise<string>;
  onEvent?: (e: HealEvent) => void;
}
