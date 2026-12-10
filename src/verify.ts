import { Check, Report, Verification } from './types';
import { LENGTH_ITEMS, WEIGHT_KEYS, checkCompliance } from './contract';
import { NEAR_DUPLICATE, jaccard, tokens } from './evaluator';

const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const section = (text: string, head: string) => {
  const i = text.indexOf(head); if (i < 0) return '';
  const rest = text.slice(i + head.length); const j = rest.search(/^## /m);
  return j < 0 ? rest : rest.slice(0, j);
};

/** Independent post-hoc verification of a finished report. Never trusts the agent's own bookkeeping. */
export function verifyReport(r: Report): Verification {
  const c = r.contract, checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string, severity: 'error' | 'warn' = 'error') =>
    checks.push({ name, pass, severity, detail: pass ? 'ok' : detail });
  const shown = Math.min(LENGTH_ITEMS[c.length], r.findings.length);

  const issues = checkCompliance(r.output, c);
  add('contract_compliance', !issues.length, issues.join('; '));

  // every citation marker must point at a listed source
  let badCite = false, maxCite = 0;
  if (c.format === 'json') {
    try { const j = JSON.parse(r.output); const ids = new Set((j.sources ?? []).map((s: any) => s.id)); badCite = !(j.points ?? []).every((p: any) => ids.has(p.source)); }
    catch { badCite = true; }
  } else {
    for (const m of r.output.matchAll(/\[\^?(\d+)\](?!\()/g)) maxCite = Math.max(maxCite, +m[1]);
    badCite = maxCite > shown;
  }
  add('citations_resolve', !badCite, `citation [${maxCite}] points past the ${shown} listed sources`);

  const urls = r.findings.map(f => f.url);
  add('sources_unique', new Set(urls).size === urls.length, 'duplicate source URLs');
  add('urls_safe', urls.every(u => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } }), 'non-http(s) or malformed source URL');
  add('scores_bounded', r.findings.every(f => Number.isFinite(f.score) && f.score >= 0 && f.score <= 1 + 1e-9), 'score outside [0,1]');
  const wsum = WEIGHT_KEYS.reduce((a, k) => a + (c.weights?.[k] ?? NaN), 0);
  add('weights_valid', Math.abs(wsum - 1) <= 0.01 && WEIGHT_KEYS.every(k => c.weights[k] >= 0), `ranking weights sum to ${wsum}`);
  add('ranking_sorted', r.findings.every((f, i) => i === 0 || r.findings[i - 1].score + 1e-12 >= f.score), 'findings are not sorted by score');
  add('budget_respected', r.stats.searches <= c.limits.maxSearches && r.stats.depth <= c.limits.maxDepth && r.stats.seconds <= c.limits.maxSeconds + 2,
    `searches ${r.stats.searches}/${c.limits.maxSearches}, depth ${r.stats.depth}/${c.limits.maxDepth}, ${r.stats.seconds.toFixed(1)}s/${c.limits.maxSeconds}s`);
  add('length_respected', r.findings.length <= LENGTH_ITEMS[c.length], 'too many sources for the requested length');
  if (c.recencyYears) {
    const cutoff = r.asOf - c.recencyYears * 365.25 * 864e5;
    add('recency_respected', r.findings.every(f => { const t = Date.parse(f.date ?? ''); return isNaN(t) || t >= cutoff; }), `a source is older than ${c.recencyYears} years`);
  }
  // each bullet must trace back to the source it cites
  if (c.format === 'markdown' || c.format === 'bullets') {
    const block = c.format === 'markdown' ? section(r.output, '## Key findings') : r.output.split(/\n\s*\n/)[0];
    let untraced = 0, total = 0;
    for (const m of block.matchAll(/^- (.*?) \[\^?(\d+)\]$/gm)) {
      total++; const f = r.findings[+m[2] - 1]; const probe = alnum(m[1].replace(/…$/, '')).slice(0, 40);
      if (!f || !alnum(`${f.snippet} ${f.title}`).includes(probe)) untraced++;
    }
    add('points_trace_to_sources', untraced === 0, `${untraced}/${total} bullet(s) not found in the cited source`);
  }
  if (c.format === 'markdown' && r.findings.length) {
    const s = section(r.output, '## Summary').trim();
    add('summary_cited', /\[\^?\d+\][.!?]?$/.test(s), 'summary does not end with a citation', 'warn');
  }
  const sets = r.findings.slice(0, shown).map(f => tokens(`${f.title} ${f.snippet}`));
  let dup = false; for (let i = 0; i < sets.length; i++) for (let j = i + 1; j < sets.length; j++) if (jaccard(sets[i], sets[j]) >= NEAR_DUPLICATE) dup = true;
  add('no_near_duplicates', !dup, 'two shown sources are near-identical (repetition)');
  add('excluded_respected', r.findings.every(f => !r.exclude.includes(f.url)), 'a source the user asked to exclude was returned');
  if (c.format === 'markdown' || c.format === 'bullets') {
    const lines = r.output.split('\n').filter(l => /^- /.test(l) && !/^- \*\*/.test(l) && !/^- (Depth|Ranking|Self-healing)/.test(l)).map(l => alnum(l.replace(/\[\^?\d+\]/g, '')));
    add('no_repeated_points', new Set(lines).size === lines.length, 'the same bullet appears twice');
  }
  add('has_sources', r.findings.length > 0, 'no sources were found', 'warn');
  return { ok: checks.every(k => k.pass || k.severity === 'warn'), checks };
}
