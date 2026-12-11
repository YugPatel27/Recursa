import { applyAnswers, finalize, isComplete, nextQuestions, summarize } from './clarifier';
import { HARD_CAPS, formulaText, sanitizePartial, validateContract } from './contract';
import { research } from './agent';
import { buildDeps } from './config';
import { checkAccess, clientKey, readJsonBody } from './http';
import { RateLimiter } from './ratelimit';
import { makeCodeLLM, makeLLM } from './llm';
import { generateCodeAssistantResponse, validateCodeRequest } from './code-assistant';
import { Deps } from './types';
import { VERSION } from './version';

type Env = Record<string, string | undefined>;
const limiters = new Map<string, RateLimiter>();
export const resetRateLimits = () => limiters.clear();

function limited(req: Request, env: Env, name: string, dflt: number): Response | null {
  const raw = env.RATE_LIMIT_PER_MIN; const limit = raw !== undefined && raw !== '' && isFinite(+raw) ? +raw : dflt;
  const id = `${name}:${limit}`;
  if (!limiters.has(id)) limiters.set(id, new RateLimiter(limit));
  const r = limiters.get(id)!.check(clientKey(req));
  return r.ok ? null : Response.json({ error: 'rate limit exceeded, slow down' }, { status: 429, headers: { 'retry-after': String(r.retryAfter) } });
}

/** Stateless clarification: the client holds `partial` and sends it back with new answers each turn. Everything it sends is untrusted. */
export async function handleClarify(req: Request, env: Env = process.env): Promise<Response> {
  const denied = checkAccess(req, env); if (denied) return denied;
  const slow = limited(req, env, 'clarify', 120); if (slow) return slow;
  const body = await readJsonBody(req); if (!body.ok) return body.res;
  const b = body.json;
  if (!b || typeof b !== 'object' || Array.isArray(b)) return Response.json({ error: 'body must be a JSON object' }, { status: 400 });
  let partial = sanitizePartial(b.partial);
  if (typeof b.question === 'string' && !partial.goal) partial = sanitizePartial({ ...partial, goal: b.question });
  const answers = b.answers && typeof b.answers === 'object' && !Array.isArray(b.answers) ? b.answers : {};
  const applied = applyAnswers(partial, answers);
  const complete = isComplete(applied.partial);
  return Response.json({
    partial: applied.partial, rejected: applied.rejected, reasons: applied.reasons, complete,
    questions: complete ? [] : nextQuestions(applied.partial),
    contract: complete ? finalize(applied.partial) : undefined,
    summary: complete ? summarize(applied.partial) : undefined,
  });
}

export async function handleResearch(req: Request, env: Env = process.env, deps?: Deps): Promise<Response> {
  const denied = checkAccess(req, env); if (denied) return denied;
  const slow = limited(req, env, 'research', 20); if (slow) return slow;
  const body = await readJsonBody(req); if (!body.ok) return body.res;
  const v = validateContract(body.json?.contract);
  if (!v.ok) return Response.json({ error: 'invalid contract', details: v.errors }, { status: 400 });
  const rawEx = body.json?.exclude;
  if (rawEx !== undefined && !(Array.isArray(rawEx) && rawEx.length <= 100 && rawEx.every((u: unknown) => typeof u === 'string' && u.length <= 500)))
    return Response.json({ error: 'invalid contract', details: ['exclude must be a list of at most 100 URLs'] }, { status: 400 });
  const contract = v.contract.onConflict === 'ask' ? { ...v.contract, onConflict: 'show_both' as const } : v.contract; // no interactivity over HTTP
  let d: Deps;
  try { d = deps ?? buildDeps(env); } catch (e: any) { return Response.json({ error: String(e?.message ?? e) }, { status: 500 }); }
  const report = await research(contract.goal, contract, d, { exclude: rawEx });
  return Response.json({
    output: report.output, format: contract.format, formula: formulaText(contract.weights), asOf: new Date(report.asOf).toISOString(),
    stats: report.stats, conflicts: report.conflicts, events: report.events, verification: report.verification,
    findings: report.findings.map(f => ({ title: f.title, url: f.url, provider: f.provider, date: f.date ?? null, score: +f.score.toFixed(3), signals: f.signals })),
  });
}

export async function handleCode(req: Request, env: Env = process.env, codeLLM?: Deps['llm']): Promise<Response> {
  const denied = checkAccess(req, env); if (denied) return denied;
  const slow = limited(req, env, 'code', 10); if (slow) return slow;
  const body = await readJsonBody(req); if (!body.ok) return body.res;
  const input = validateCodeRequest(body.json);
  if (!input.ok) return Response.json({ error: input.error }, { status: 400 });
  let llm: Deps['llm'];
  try { llm = codeLLM === undefined ? makeCodeLLM(env) : codeLLM; }
  catch (e: any) { return Response.json({ error: String(e?.message ?? e) }, { status: 503 }); }
  if (!llm) return Response.json({ error: 'Code assistant is disabled. Configure local Ollama or an OpenRouter model ending in :free.' }, { status: 503 });
  try {
    const output = await generateCodeAssistantResponse(llm, input.mode, input.prompt, input.code);
    if (!output.trim()) return Response.json({ error: 'The configured free model returned an empty response. Try again.' }, { status: 502 });
    return Response.json({ mode: input.mode, model: llm.name, output });
  } catch (e: any) {
    if (llm.name.startsWith('ollama:')) {
      const model = llm.name.slice('ollama:'.length);
      return Response.json({
        error: `Ollama request failed for "${model}". Make sure the configured Ollama server is running and the model is installed (ollama pull ${model}), then retry.`,
      }, { status: 503 });
    }
    return Response.json({ error: `Code assistant request failed: ${String(e?.message ?? e)}` }, { status: 502 });
  }
}

export function handleHealth(env: Env = process.env): Response {
  let llm = 'none';
  try { llm = makeLLM(env)?.name ?? 'none'; } catch { llm = 'misconfigured'; }
  return Response.json({ ok: llm !== 'misconfigured', version: VERSION, mode: env.RECURSA_MODE === 'offline' ? 'offline' : 'live', llm, caps: HARD_CAPS, accessProtected: !!env.ACCESS_KEY,
    providers: (env.SEARCH_PROVIDERS ?? 'wikipedia,hackernews,arxiv').split(',').map(s => s.trim()).filter(Boolean) });
}
