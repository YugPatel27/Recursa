import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CircuitBreaker, askJson, extractJson, withRetry } from '../src/healer';
import { ScriptedLLM } from '../src/mock';

const ctx = () => { const events: string[] = []; return { events, emit: (k: string) => events.push(k), sleep: async () => {} }; };

test('withRetry retries transient errors then succeeds', async () => {
  const c = ctx(); let n = 0;
  const v = await withRetry(async () => { if (++n < 3) throw new Error('flaky'); return 'ok'; }, { label: 't', ...c });
  assert.equal(v, 'ok'); assert.equal(n, 3); assert.deepEqual(c.events, ['retry', 'retry']);
});

test('withRetry gives up after max attempts', async () => {
  let n = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error('down'); }, { label: 't', retries: 2, ...ctx() }), /down/);
  assert.equal(n, 3);
});

test('withRetry does not retry fatal errors (e.g. HTTP 404)', async () => {
  let n = 0;
  await assert.rejects(withRetry(async () => { n++; throw Object.assign(new Error('nf'), { fatal: true }); }, { label: 't', ...ctx() }));
  assert.equal(n, 1);
});

test('circuit breaker opens after threshold, then half-opens after cooldown', () => {
  let t = 0; const b = new CircuitBreaker(2, 1000, () => t);
  b.failure(); assert.equal(b.isOpen(), false);
  b.failure(); assert.equal(b.isOpen(), true);
  t = 1001; assert.equal(b.isOpen(), false);
  b.failure(); assert.equal(b.isOpen(), true);
  t = 3000; b.isOpen(); b.success(); assert.equal(b.isOpen(), false);
});

test('extractJson handles fences and surrounding prose', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! Here you go: {"a":2} hope that helps'), { a: 2 });
  assert.deepEqual(extractJson('[1,2]'), [1, 2]);
  assert.equal(extractJson('nope'), undefined);
});

test('askJson repairs invalid output by re-prompting with the error', async () => {
  const c = ctx(); let n = 0;
  const llm = new ScriptedLLM(() => (++n === 1 ? 'oops not json' : '{"ok":true}'));
  const v = await askJson(llm, 'p', (x: any) => (x?.ok ? x : null), c);
  assert.deepEqual(v, { ok: true });
  assert.deepEqual(c.events, ['json_repair']);
  assert.match(llm.prompts[1], /not valid JSON/);
});

test('askJson returns null (never throws) when the LLM keeps failing', async () => {
  const c = ctx();
  assert.equal(await askJson(new ScriptedLLM(() => 'nope'), 'p', () => null, c, 2), null);
  assert.equal(await askJson(new ScriptedLLM(() => { throw new Error('dead'); }), 'p', () => null, c), null);
  assert.ok(c.events.includes('llm_error'));
});
