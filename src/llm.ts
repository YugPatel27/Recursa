import { LLM } from './types';
import { FetchFn } from './search';

const post = async (fetchFn: FetchFn, url: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetchFn(url, { method: 'POST', signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!res.ok) { const e: any = new Error(`LLM HTTP ${res.status}`); e.fatal = res.status >= 400 && res.status < 500 && res.status !== 429; throw e; }
  return res.json() as Promise<any>;
};

/** Local, free. Requires Ollama running (https://ollama.com). */
export function ollama(url: string, model: string, fetchFn: FetchFn = fetch): LLM {
  return { name: `ollama:${model}`, async complete(prompt, o) {
    const j = await post(fetchFn, `${url.replace(/\/$/, '')}/api/generate`,
      { model, prompt, stream: false, ...(o?.json ? { format: 'json' } : {}) });
    return String(j.response ?? '');
  } };
}

/** Any OpenAI-compatible endpoint (Groq, OpenRouter ":free" models, Gemini's compat endpoint, LM Studio, ...). */
export function openaiCompatible(baseUrl: string, apiKey: string, model: string, fetchFn: FetchFn = fetch): LLM {
  return { name: `openai-compat:${model}`, async complete(prompt) {
    const j = await post(fetchFn, `${baseUrl.replace(/\/$/, '')}/chat/completions`,
      { model, temperature: 0.2, messages: [{ role: 'user', content: prompt }] }, { authorization: `Bearer ${apiKey}` });
    return String(j.choices?.[0]?.message?.content ?? '');
  } };
}

/** Default is null = no LLM at all: the agent runs in fully extractive mode, free and offline-capable. */
export function makeLLM(env: Record<string, string | undefined>, fetchFn: FetchFn = fetch): LLM | null {
  switch ((env.LLM_PROVIDER ?? 'none').toLowerCase()) {
    case 'ollama': return ollama(env.OLLAMA_URL ?? 'http://localhost:11434', env.OLLAMA_MODEL ?? 'llama3.2', fetchFn);
    case 'openai':
      if (!env.LLM_BASE_URL || !env.LLM_API_KEY || !env.LLM_MODEL) throw new Error('LLM_PROVIDER=openai needs LLM_BASE_URL, LLM_API_KEY and LLM_MODEL');
      return openaiCompatible(env.LLM_BASE_URL, env.LLM_API_KEY, env.LLM_MODEL, fetchFn);
    default: return null;
  }
}
