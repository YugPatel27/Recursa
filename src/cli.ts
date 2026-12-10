import * as readline from 'node:readline/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { applyAnswers, isComplete, nextQuestions, finalize } from './clarifier';
import { clampLimits, defaultContract, validateContract } from './contract';
import { research } from './agent';
import { buildDeps } from './config';
import { Contract, Question } from './types';

function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {}; const _: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const n = argv[i + 1]; if (['depth', 'out', 'contract'].includes(k) && n) { flags[k] = n; i++; } else flags[k] = true; }
    else _.push(a);
  }
  return { flags, _ };
}

async function ask(rl: readline.Interface, q: Question): Promise<string> {
  console.log(`\n? ${q.text}`);
  q.options?.forEach((o, i) => console.log(`   ${i + 1}) ${o}`));
  return rl.question('> ');
}

async function interview(goal: string, rl: readline.Interface): Promise<Contract> {
  let partial: Partial<Contract> = { goal };
  console.log('\nBefore I research, let me lock down your output standards.');
  while (!isComplete(partial)) {
    const answers: Record<string, string> = {};
    for (const q of nextQuestions(partial)) answers[q.id] = await ask(rl, q);
    const r = applyAnswers(partial, answers);
    partial = r.partial;
    if (r.rejected.length) console.log(`  (I didn't understand: ${r.rejected.join(', ')}. I'll ask again.)`);
  }
  return finalize(partial);
}

async function main(): Promise<number> {
  const { flags, _ } = parseArgs(process.argv.slice(2));
  const [cmd, ...rest] = _;
  if (cmd !== 'research' || !rest.length) {
    console.error('Usage: tsx src/cli.ts research "<question>" [--yes] [--offline] [--verbose] [--depth N] [--contract file.json] [--out file.md]');
    return 1;
  }
  const goal = rest.join(' ');
  const deps = buildDeps(process.env, { offline: !!flags.offline });
  if (flags.verbose) deps.onEvent = e => console.error(`  · [${e.kind}] ${e.detail}`);

  let contract: Contract; let rl: readline.Interface | undefined;
  if (flags.contract) {
    const v = validateContract(JSON.parse(readFileSync(String(flags.contract), 'utf8')));
    if (!v.ok) { console.error('Invalid contract:\n- ' + v.errors.join('\n- ')); return 1; }
    contract = v.contract;
  } else if (flags.yes || !process.stdin.isTTY) {
    contract = defaultContract(goal);
  } else {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    contract = await interview(goal, rl);
    deps.ask = q => ask(rl!, q);
  }
  if (flags.offline) contract = { ...contract, sources: ['mock'] };
  if (flags.depth) contract = { ...contract, limits: clampLimits({ ...contract.limits, maxDepth: Number(flags.depth) }) };

  console.error(`\nResearching "${contract.goal}" (LLM: ${deps.llm?.name ?? 'none, extractive mode'})…`);
  const report = await research(contract.goal, contract, deps);
  rl?.close();
  console.log('\n' + report.output + '\n');
  if (flags.out) { writeFileSync(String(flags.out), report.output); console.error(`Saved to ${flags.out}`); }
  return 0;
}
main().then(c => process.exit(c), e => { console.error(e); process.exit(1); });
