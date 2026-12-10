import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyAnswers, finalize, isComplete, nextQuestions } from '../src/clarifier';
import { defaultContract, validateContract } from '../src/contract';
import { Contract } from '../src/types';

test('asks for the goal first when it is missing', () => {
  assert.deepEqual(nextQuestions({}).map(q => q.id), ['goal']);
});

test('asks at most 3 focused questions per turn, in order', () => {
  const qs = nextQuestions({ goal: 'x' });
  assert.deepEqual(qs.map(q => q.id), ['audience', 'format', 'length']);
});

test('full interview ends with a confirmation step and a valid contract', () => {
  let p: Partial<Contract> = { goal: 'vector dbs' };
  let turns = 0;
  while (!isComplete(p) && turns++ < 10) {
    const answers: Record<string, string> = {};
    for (const q of nextQuestions(p)) answers[q.id] = q.id === 'confirm' ? 'yes' : '1';
    p = applyAnswers(p, answers).partial;
  }
  assert.ok(isComplete(p));
  assert.ok(turns <= 5, `took ${turns} turns`);
  assert.equal(validateContract(finalize(p)).ok, true);
});

test('skips questions that were already answered', () => {
  const ids = nextQuestions({ goal: 'x', audience: 'manager', format: 'table' }).map(q => q.id);
  assert.ok(!ids.includes('audience') && !ids.includes('format'));
});

test('re-asks rejected answers instead of guessing', () => {
  const r = applyAnswers({ goal: 'x' }, { format: 'banana', length: '2' });
  assert.deepEqual(r.rejected, ['format']);
  assert.equal(r.partial.length, 'medium');
  assert.ok(nextQuestions(r.partial).some(q => q.id === 'format'));
});

test('answering "no" at confirmation starts the interview over', () => {
  const full = { ...defaultContract('x'), confirmed: false };
  assert.equal(nextQuestions(full)[0].id, 'confirm');
  const r = applyAnswers(full, { confirm: 'no' });
  assert.deepEqual(r.partial, { goal: 'x' });
});

test('custom audience text and source lists are accepted', () => {
  const r = applyAnswers({ goal: 'x' }, { audience: 'startup founders', sources: 'wikipedia, arxiv' });
  assert.equal(r.partial.audience, 'startup founders');
  assert.deepEqual(r.partial.sources, ['wikipedia', 'arxiv']);
  assert.deepEqual(applyAnswers({ goal: 'x' }, { sources: 'bing' }).rejected, ['sources']);
});

test('contract validation rejects unconfirmed or malformed contracts and clamps limits', () => {
  assert.equal(validateContract({ ...defaultContract('x'), confirmed: false }).ok, false);
  assert.equal(validateContract({ ...defaultContract('x'), format: 'pdf' }).ok, false);
  const v = validateContract({ ...defaultContract('x'), limits: { maxDepth: 99, maxSeconds: 9999, maxSearches: 999 } });
  assert.ok(v.ok && v.contract.limits.maxSeconds <= 25 && v.contract.limits.maxDepth <= 3 && v.contract.limits.maxSearches <= 12);
});
