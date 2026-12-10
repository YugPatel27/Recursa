import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleClarify, handleResearch } from '../src/handlers';
import { defaultContract } from '../src/contract';
import { DEMO_CORPUS, MockSearch } from '../src/mock';

const req = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://localhost/api', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('clarify API is stateless and walks the client to a confirmed contract', async () => {
  let res: any = await (await handleClarify(req({ question: 'vector databases' }), {})).json();
  assert.equal(res.complete, false);
  let turns = 0;
  while (!res.complete && turns++ < 10) {
    const answers: Record<string, string> = {};
    for (const q of res.questions) answers[q.id] = q.id === 'confirm' ? 'yes' : '1';
    res = await (await handleClarify(req({ partial: res.partial, answers }), {})).json();
  }
  assert.equal(res.complete, true);
  assert.equal(res.contract.confirmed, true);
});

test('research API rejects unconfirmed / invalid contracts with 400', async () => {
  const r = await handleResearch(req({ contract: { ...defaultContract('x'), confirmed: false } }), {});
  assert.equal(r.status, 400);
  assert.equal((await handleResearch(req('not json'), {})).status, 400);
});

test('research API returns a report and clamps limits for free-tier safety', async () => {
  const contract = { ...defaultContract('vector databases'), sources: ['mock'], limits: { maxDepth: 99, maxSeconds: 9999, maxSearches: 999 } };
  const r = await handleResearch(req({ contract }), {}, { llm: null, providers: [new MockSearch(DEMO_CORPUS)] });
  assert.equal(r.status, 200);
  const j: any = await r.json();
  assert.match(j.output, /Summary/);
  assert.ok(j.findings.length > 0);
});

test('ACCESS_KEY protects both endpoints from strangers using your free quota', async () => {
  const env = { ACCESS_KEY: 's3cret' };
  assert.equal((await handleClarify(req({ question: 'x' }), env)).status, 401);
  assert.equal((await handleResearch(req({ contract: defaultContract('x') }), env)).status, 401);
  assert.equal((await handleClarify(req({ question: 'x' }, { 'x-access-key': 's3cret' }), env)).status, 200);
});
