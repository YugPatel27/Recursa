import { Conflict, Contract, Deps, Finding, HealEvent, Report, SearchProvider, Source } from './types';
import { LENGTH_ITEMS } from './contract';
import { CircuitBreaker, HealCtx, askJson, withRetry } from './healer';
import { expandQueries, rewriteQuery } from './search';
import { authority, diversify, informationGain, passesRecency, rank } from './evaluator';
import { verifyReport } from './verify';
import { synthesize } from './synthesizer';
import { conflictQuestion } from './clarifier';

const MIN_GAIN = 0.15, MIN_SCORE = 0.2;
const uniq = <T>(a: T[]) => [...new Set(a)];

const heuristicPlan = (q: string) => [q, `${q} benefits and use cases`, `${q} problems and criticism`, `${q} alternatives comparison`];
const validatePlan = (x: any): string[] | null => {
  const a = x?.subQuestions;
  if (!Array.isArray(a) || !a.length || a.length > 5 || !a.every((s: unknown) => typeof s === 'string' && s.trim() && s.length <= 160)) return null;
  return a.map((s: string) => s.trim());
};
const validateGaps = (x: any): string[] | null => {
  const a = x?.gaps;
  return Array.isArray(a) && a.every((s: unknown) => typeof s === 'string') ? a.map((s: string) => s.trim()).filter(Boolean).slice(0, 3) : null;
};

/** Untrusted search results: only http(s) URLs, no control characters, bounded lengths. */
export function cleanSource(s: Source): Source | null {
  const url = String(s?.url ?? '').trim();
  try { const u = new URL(url); if (u.protocol !== 'http:' && u.protocol !== 'https:') return null; } catch { return null; }
  const c = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const title = c(s.title, 200);
  return title ? { ...s, url, title, snippet: c(s.snippet, 1000), provider: c(s.provider, 40) } : null;
}

export interface ResearchOptions { /** URLs the user has already seen; never returned again ("show me different sources"). */ exclude?: string[] }

export async function research(question: string, contract: Contract, deps: Deps, options: ResearchOptions = {}): Promise<Report> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const start = now(), deadline = start + contract.limits.maxSeconds * 1000;
  const exclude = new Set((options.exclude ?? []).map(String));
  // when the user has already seen N sources, look N results deeper so exclusions don't crowd out new ones
  const fetchLimit = Math.min(5 + exclude.size, 25);
  const events: HealEvent[] = [];
  const emit = (kind: string, detail: string) => { const e = { at: now() - start, kind, detail }; events.push(e); deps.onEvent?.(e); };
  const ctx: HealCtx = { emit, sleep };

  let providers = deps.providers.filter(p => contract.sources.includes(p.name));
  if (!providers.length) { providers = deps.providers; emit('sources_fallback', 'no configured provider matches the contract; using all configured providers'); }
  const breakers = new Map(providers.map(p => [p.name, new CircuitBreaker(3, 60_000, now)]));

  const found = new Map<string, Finding>();
  let searches = 0, depthReached = 0, stopReason = '', rejectedSources = 0, excludedCount = 0;
  const stop = (): boolean => {
    if (stopReason) return true;
    if (now() >= deadline) { stopReason = 'time'; return true; }
    if (searches >= contract.limits.maxSearches) { stopReason = 'searches'; return true; }
    return false;
  };

  /** Every provider call is bounded by the remaining time budget, so a hung API can't blow the serverless limit. */
  function raceDeadline<T>(p: Promise<T>): Promise<T> {
    const remaining = deadline - now();
    if (remaining <= 0) { p.catch(() => {}); return Promise.reject(Object.assign(new Error('time budget exhausted'), { fatal: true })); }
    let timer: ReturnType<typeof setTimeout>;
    const t = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error(`timed out after ${Math.round(remaining)}ms`), { fatal: true })), remaining); });
    return Promise.race([p, t]).finally(() => clearTimeout(timer));
  }

  async function searchOne(p: SearchProvider, query: string): Promise<Source[]> {
    const br = breakers.get(p.name)!;
    if (br.isOpen()) { emit('circuit_open', `${p.name} skipped (too many failures)`); return []; }
    if (stop()) return [];
    searches++;
    try {
      let res = await withRetry(() => raceDeadline(p.search(query, fetchLimit)), { label: `${p.name} "${query}"`, retries: 2, baseMs: 300, ...ctx });
      br.success();
      if (!res.length) {
        const rq = rewriteQuery(query);
        if (rq && rq !== query.toLowerCase() && !stop()) {
          searches++;
          emit('query_rewrite', `${p.name}: "${query}" → "${rq}"`);
          res = await withRetry(() => raceDeadline(p.search(rq, fetchLimit)), { label: `${p.name} "${rq}"`, retries: 1, baseMs: 300, ...ctx });
        }
      }
      return res;
    } catch (e: any) {
      br.failure(); emit('provider_failed', `${p.name}: ${e?.message ?? e}`); return [];
    }
  }

  async function explore(subs: string[], depth: number): Promise<void> {
    depthReached = Math.max(depthReached, depth);
    let fetched = 0, added = 0;
    const hits = new Map<string, Set<string>>();

    for (let i = 0; i < subs.length && !stop(); i++) {
      const sub = subs[i];
      const pats = expandQueries(sub, contract);
      // deeper levels rotate to a different search pattern (contrarian, comparison, exact, ...)
      const qs = depth === 0 || pats.length < 2 ? [sub] : uniq([sub, pats[1 + ((depth - 1 + i) % (pats.length - 1))].query]);
      const results = await Promise.all(providers.flatMap(p => qs.map(q => searchOne(p, q))));
      for (const list of results) for (const raw of list) {
        const s = cleanSource(raw);
        if (!s) { rejectedSources++; continue; }
        if (exclude.has(s.url)) { excludedCount++; continue; }   // already seen: not a failure, and not "new information"
        fetched++;
        if (!passesRecency(s, contract.recencyYears, now())) continue;
        (hits.get(sub) ?? hits.set(sub, new Set()).get(sub)!).add(s.url);
        if (!found.has(s.url)) { found.set(s.url, { ...s, query: sub, depth, score: 0 }); added++; }
      }
    }
    for (const f of rank([...found.values()], question, now(), contract.weights)) found.set(f.url, f);
    const gain = informationGain(added, fetched);
    emit('level_done', `depth ${depth}: fetched ${fetched}, new ${added}, gain ${gain.toFixed(2)}`);

    if (depth >= contract.limits.maxDepth) { stopReason ||= 'depth'; return; }
    if (stop()) return;
    if (gain < MIN_GAIN) { stopReason ||= 'low-gain'; return; }

    // gap detection: sub-questions that did not produce at least 2 relevant sources, plus LLM-suggested gaps
    let gaps = subs.filter(s => [...(hits.get(s) ?? [])].filter(u => (found.get(u)?.score ?? 0) >= MIN_SCORE).length < 2);
    if (deps.llm) {
      const top = [...found.values()].slice(0, 8);
      const g = await askJson(deps.llm,
        `[TASK:gaps]\nGoal: ${question}\nCurrent depth: ${depth}\nSources so far:\n${top.map((f, i) => `${i + 1}. ${f.title}`).join('\n')}\n` +
        'Reply ONLY JSON: {"gaps": ["sub-question", ...]} listing up to 3 missing aspects (empty array if complete).', validateGaps, ctx, 2);
      const lower = new Set(subs.map(s => s.toLowerCase()));
      gaps = uniq([...gaps, ...(g ?? []).filter(x => !lower.has(x.toLowerCase()))]);
    }
    gaps = gaps.slice(0, 3);
    if (!gaps.length) { stopReason ||= 'no-gaps'; return; }
    emit('recurse', `depth ${depth} → ${depth + 1} for ${gaps.length} gap(s): ${gaps.join(' | ')}`);
    await explore(gaps, depth + 1);
  }

  // ---- plan ----
  let subs = heuristicPlan(question);
  if (deps.llm) {
    const p = await askJson(deps.llm,
      `[TASK:plan]\nQuestion: ${question}\nAudience: ${contract.audience}\nReply ONLY JSON: {"subQuestions": ["..."]} with 2-4 short, search-friendly sub-questions.`,
      validatePlan, ctx, 2);
    if (p) subs = p; else emit('plan_fallback', 'LLM plan unusable; using heuristic plan');
  }
  await explore(subs, 0);
  if (!stopReason) stopReason = 'complete';

  // ---- conflicts ----
  const div = diversify([...found.values()].sort((a, b) => b.score - a.score));
  const ranked = div.kept;
  if (div.dropped) emit('near_duplicate_dropped', `${div.dropped} near-identical source(s) removed to avoid repetition`);
  if (rejectedSources) emit('source_rejected', `${rejectedSources} result(s) dropped: missing title or non-http(s) URL`);
  if (excludedCount) emit('excluded', `${excludedCount} previously-seen result(s) skipped`);
  let conflicts: Conflict[] = [];
  if (deps.llm && ranked.length >= 2 && now() < deadline) {
    const top = ranked.slice(0, 8);
    const cs = await askJson(deps.llm,
      `[TASK:conflicts]\nSources:\n${top.map((f, i) => `${i + 1}. ${f.title}: ${f.snippet}`).join('\n')}\n` +
      'Reply ONLY JSON: {"conflicts":[{"topic":"","a":1,"b":2,"note":""}]} for sources that directly contradict each other (empty array if none).',
      (x: any) => Array.isArray(x?.conflicts) ? x.conflicts.filter((c: any) => Number.isInteger(c?.a) && Number.isInteger(c?.b) && c.a !== c.b && c.a >= 1 && c.b >= 1 && c.a <= top.length && c.b <= top.length && typeof c.topic === 'string')
        .map((c: any): Conflict => ({ topic: c.topic, a: c.a, b: c.b, note: String(c.note ?? '') })) : null, ctx, 2);
    conflicts = cs ?? [];
  }
  if (conflicts.length) {
    let rule = contract.onConflict;
    if (rule === 'ask') {
      if (deps.ask) {
        const ans = (await deps.ask(conflictQuestion(conflicts[0], ranked))).trim().toLowerCase();
        rule = (['show_both', 'prefer_newest', 'prefer_authoritative'] as const).find(r => r === ans) ?? 'show_both';
      } else { rule = 'show_both'; emit('conflict_rule', 'no interactive session; showing both sides'); }
    }
    for (const c of conflicts) {
      const A = ranked[c.a - 1], B = ranked[c.b - 1];
      if (rule === 'prefer_newest') { const da = Date.parse(A.date ?? ''), db = Date.parse(B.date ?? ''); if (!isNaN(da) && !isNaN(db) && da !== db) c.preferred = da > db ? c.a : c.b; }
      if (rule === 'prefer_authoritative') { const aa = authority(A), ab = authority(B); if (aa !== ab) c.preferred = aa > ab ? c.a : c.b; }
    }
  }
  if (!ranked.length) emit('no_results', exclude.size ? 'no NEW sources found beyond the ones you already saw' : 'no sources found; try different sources or a broader question');

  const stats = { depth: depthReached, searches, seconds: (now() - start) / 1000, stopReason };
  const output = await synthesize(question, contract, ranked, conflicts, deps.llm, ctx, stats, events.filter(e => e.kind !== 'level_done' && e.kind !== 'recurse').map(e => e.kind));
  const report: Report = { asOf: start, exclude: [...exclude], verification: { ok: true, checks: [] }, question, contract, output,
    findings: ranked.slice(0, LENGTH_ITEMS[contract.length]), conflicts, events, stats: { ...stats, seconds: (now() - start) / 1000 } };
  report.verification = verifyReport(report);
  if (!report.verification.ok) emit('verification_failed', report.verification.checks.filter(c => !c.pass && c.severity === 'error').map(c => c.name).join(', '));
  return report;
}
