import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { allCases, compareProfiles, leaveOneOut, optimize, rankingBacktest, E2E } from './engine';
import { PROFILES, formulaText } from '../src/contract';

const BASELINE = path.join(__dirname, 'baseline.json');
const TOL = { ndcg3: 0.02, factCoverage: 0.05 };
/** Below this many labeled cases, any 'optimal' weights mostly reflect the author's labeling bias, so we refuse to recommend them. */
const MIN_CASES_FOR_TUNING = 20;
const f = (n: number) => n.toFixed(3);

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const CASES = allCases();
  const update = argv.includes('--update-baseline');
  const rows = await compareProfiles();
  console.log(`\nBACKTEST · ${CASES.length} labeled cases, each replayed AS OF its own date\n`);
  console.log('profile            | rank nDCG@3  P@3   MRR | e2e nDCG@3  P@3  R@5  facts  verified');
  for (const [name, r] of Object.entries(rows))
    console.log(`${name.padEnd(18)} | ${f(r.ranking.ndcg3)}      ${f(r.ranking.p3)} ${f(r.ranking.mrr)} | ${f(r.e2e.ndcg3)}     ${f(r.e2e.p3)} ${f(r.e2e.recall5)} ${f(r.e2e.factCoverage)}  ${r.e2e.verified ? '✓' : '✗'}`);
  console.log('\nPer-case nDCG@3 (ranking layer):');
  for (const c of CASES) console.log(`  ${c.id.padEnd(13)} ${Object.entries(PROFILES).map(([n, w]) => `${n}=${f(rankingBacktest(c, w).ndcg3)}`).join('  ')}   — ${c.why}`);

  const cv = leaveOneOut(CASES);
  const all = optimize(CASES);
  const degenerate = Object.values(all.weights).some(v => v >= 0.9);
  console.log('\nWeight search with leave-one-case-out cross-validation (grid step 0.1):');
  console.log(`  fitted on training cases: nDCG@3 ${f(cv.trainNdcg)}  →  on HELD-OUT cases: ${f(cv.optimizedHeldOut)}  (balanced default on the same held-out cases: ${f(cv.balancedHeldOut)})`);
  console.log(`  overfit gap: ${f(cv.trainNdcg - cv.optimizedHeldOut)}   best weights on ALL cases: ${formulaText(all.weights)}`);
  if (CASES.length < MIN_CASES_FOR_TUNING) console.log(`  ⚠ ONLY ${CASES.length} labeled cases (< ${MIN_CASES_FOR_TUNING}): these numbers are for illustration. Do NOT change the default weights from them.`);
  else if (degenerate) console.log('  ⚠ the optimum is a single signal: usually a sign of biased labels, not a recommendation.');
  else console.log(`  ${cv.optimizedHeldOut > cv.balancedHeldOut + 0.02 ? '→ the fitted weights generalise better than the default; consider adopting them' : '→ no reliable gain over the default; keep "balanced"'}`);

  if (update) { writeFileSync(BASELINE, JSON.stringify({ balanced: { ndcg3: rows.balanced.e2e.ndcg3, factCoverage: rows.balanced.e2e.factCoverage } }, null, 2) + '\n'); console.log('\nBaseline updated.'); return 0; }
  if (!existsSync(BASELINE)) { console.log('\nNo baseline yet. Run with --update-baseline.'); return 1; }
  const base = JSON.parse(readFileSync(BASELINE, 'utf8')).balanced as { ndcg3: number; factCoverage: number };
  const cur = rows.balanced.e2e as E2E; const problems: string[] = [];
  if (cur.ndcg3 < base.ndcg3 - TOL.ndcg3) problems.push(`nDCG@3 regressed ${f(base.ndcg3)} → ${f(cur.ndcg3)}`);
  if (cur.factCoverage < base.factCoverage - TOL.factCoverage) problems.push(`fact coverage regressed ${f(base.factCoverage)} → ${f(cur.factCoverage)}`);
  for (const [n, r] of Object.entries(rows)) if (!r.e2e.verified) problems.push(`profile ${n} produced an unverified report`);
  console.log(problems.length ? `\nREGRESSION GATE: FAIL\n  - ${problems.join('\n  - ')}` : `\nREGRESSION GATE: PASS (balanced e2e nDCG@3 ${f(cur.ndcg3)} vs baseline ${f(base.ndcg3)})`);
  return problems.length ? 1 : 0;
}
if (require.main === module) main().then(c => process.exit(c), e => { console.error(e); process.exit(1); });
