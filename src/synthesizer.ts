import { Conflict, Contract, Finding, LLM, RunStats } from './types';
import { LENGTH_ITEMS } from './contract';
import { HealCtx, withRetry } from './healer';
import { NO_SOURCES, formulaText } from './contract';

const point = (f: Finding) => {
  const s = (f.snippet || f.title).replace(/\s+/g, ' ').trim();
  const first = s.split(/(?<=[.!?])\s/)[0] ?? s;
  return (first.length > 220 ? first.slice(0, 217) + '…' : first).replace(/\|/g, '/');
};
const day = (d?: string) => (d ? d.slice(0, 10) : '—');
/** Neutralise markdown link/table syntax coming from untrusted titles. */
const safe = (t: string) => t.replace(/\[/g, '(').replace(/\]/g, ')').replace(/\|/g, '/').replace(/[\r\n]+/g, ' ');

export async function synthesize(
  question: string, c: Contract, ranked: Finding[], conflicts: Conflict[],
  llm: LLM | null, ctx: HealCtx, stats: RunStats, healKinds: string[],
): Promise<string> {
  const items = ranked.slice(0, LENGTH_ITEMS[c.length]);
  const fn = c.citations === 'footnotes';
  const mark = (n: number) => (fn ? `[^${n}]` : `[${n}]`);
  const shown = conflicts.filter(x => x.a >= 1 && x.b >= 1 && x.a <= items.length && x.b <= items.length);

  // Optional LLM summary. Uncited or mis-cited text is dropped, never shown.
  let summary = '';
  if (llm && items.length) {
    const words = { short: '60-word', medium: '120-word', long: '250-word' }[c.length];
    const prompt = `[TASK:synthesize]\nQuestion: ${question}\nAudience: ${c.audience}\nWrite a ${words} summary using ONLY the numbered sources below. Put [n] after every claim.\n` +
      items.map((f, i) => `[${i + 1}] ${f.title}: ${f.snippet}`).join('\n');
    try {
      const t = (await withRetry(() => llm.complete(prompt), { label: 'summary', retries: 1, baseMs: 300, ...ctx })).trim();
      const nums = [...t.matchAll(/\[(\d+)\]/g)].map(m => +m[1]);
      if (nums.length && nums.every(n => n >= 1 && n <= items.length)) summary = fn ? t.replace(/\[(\d+)\]/g, '[^$1]') : t;
      else ctx.emit('summary_dropped', 'LLM summary had missing or invalid citations');
    } catch (e: any) { ctx.emit('summary_failed', String(e?.message ?? e)); }
  }
  let usedInSummary = 0;   // extractive summary uses the top points; they are not repeated under "Key findings"
  if (!summary) { usedInSummary = Math.min(2, items.length); summary = items.slice(0, usedInSummary).map((f, i) => `${point(f)} ${mark(i + 1)}`).join(' ') || NO_SOURCES; }

  const sources = items.map((f, i) => fn
    ? `[^${i + 1}]: [${safe(f.title)}](${f.url}) — ${f.provider}, ${day(f.date)}`
    : `${i + 1}. [${safe(f.title)}](${f.url}) — ${f.provider}, ${day(f.date)}`);
  const conflictLines = shown.map(x => `- **${x.topic}**: ${mark(x.a)} vs ${mark(x.b)} — ${x.note}${x.preferred ? ` (preferred: ${mark(x.preferred)})` : ''}`);

  if (c.format === 'json') {
    return JSON.stringify({ question, audience: c.audience, summary,
      points: items.map((f, i) => ({ text: point(f), source: i + 1 })),
      sources: items.map((f, i) => ({ id: i + 1, title: f.title, url: f.url, provider: f.provider, date: f.date ?? null, score: +f.score.toFixed(3) })),
      conflicts: shown, stats }, null, 2);
  }
  const none = items.length ? [] : [`_${NO_SOURCES}_`, ''];
  if (c.format === 'table') {
    const rows = items.map((f, i) => `| ${i + 1} | [${safe(f.title)}](${f.url}) | ${f.provider} | ${day(f.date)} | ${f.score.toFixed(2)} | ${point(f)} ${mark(i + 1)} |`);
    return [...none, '| # | Source | Provider | Date | Score | Key point |', '|---|---|---|---|---|---|', ...rows,
      ...(fn ? ['', ...sources] : []), ...(conflictLines.length ? ['', '**Conflicts**', ...conflictLines] : [])].join('\n');
  }
  if (c.format === 'bullets') {
    return [...none, ...items.map((f, i) => `- ${point(f)} ${mark(i + 1)}`), '', '**Sources**', ...sources,
      ...(conflictLines.length ? ['', '**Conflicts**', ...conflictLines] : [])].join('\n');
  }
  const kinds = [...new Set(healKinds)].slice(0, 6).join(', ');
  return [
    `# Research: ${question}`, `_Audience: ${c.audience} · Sources: ${c.sources.join(', ')}_`, '',
    '## Summary', summary, '',
    ...(items.length > usedInSummary ? ['## Key findings', ...items.slice(usedInSummary).map((f, i) => `- ${point(f)} ${mark(i + usedInSummary + 1)}`), ''] : []),
    ...(conflictLines.length ? ['## Conflicts', ...conflictLines, ''] : []),
    '## Sources', ...sources, '',
    '## How this was researched',
    `- Depth reached: ${stats.depth} · Searches: ${stats.searches} · Time: ${stats.seconds.toFixed(1)}s · Stopped: ${stats.stopReason}`,
    `- Ranking: ${formulaText(c.weights)}`,
    `- Self-healing events: ${healKinds.length}${kinds ? ` (${kinds})` : ''}`,
  ].join('\n');
}
