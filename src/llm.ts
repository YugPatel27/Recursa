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

/** Fixed OpenRouter endpoint; configured callers only accept models explicitly marked free. */
function openrouter(apiKey: string, model: string, fetchFn: FetchFn = fetch): LLM {
  return { name: `openrouter:${model}`, async complete(prompt) {
    const j = await post(fetchFn, 'https://openrouter.ai/api/v1/chat/completions',
      { model, temperature: 0.2, messages: [{ role: 'user', content: prompt }] }, { authorization: `Bearer ${apiKey}` });
    return String(j.choices?.[0]?.message?.content ?? '');
  } };
}

/** Default is null = no LLM at all: the agent runs in fully extractive mode, free and offline-capable. */
export function makeLLM(env: Record<string, string | undefined>, fetchFn: FetchFn = fetch): LLM | null {
  switch ((env.LLM_PROVIDER ?? 'none').toLowerCase()) {
    case 'ollama': return ollama(env.OLLAMA_URL ?? 'http://localhost:11434', env.OLLAMA_MODEL ?? 'llama3.2', fetchFn);
    case 'openrouter': {
      const model = env.LLM_MODEL ?? '';
      if (!env.OPENROUTER_API_KEY) throw new Error('LLM_PROVIDER=openrouter needs OPENROUTER_API_KEY');
      if (!/^[\w.-]+\/[\w.-]+:free$/.test(model)) throw new Error('LLM_MODEL must be a free model ending in :free');
      return openrouter(env.OPENROUTER_API_KEY, model, fetchFn);
    }
    default: return null;
  }
}

/** Project assistance only uses local Ollama or explicitly free-tagged OpenRouter models. */
export function makeCodeLLM(env: Record<string, string | undefined>, fetchFn: FetchFn = fetch): LLM | null {
  switch ((env.CODE_LLM_PROVIDER ?? 'ollama').toLowerCase()) {
    case 'none': return null;
    case 'ollama':
      return ollama(env.CODE_OLLAMA_URL ?? env.OLLAMA_URL ?? 'http://localhost:11434',
        env.CODE_OLLAMA_MODEL ?? 'qwen2.5-coder:7b', fetchFn);
    case 'openrouter': {
      const model = env.CODE_OPENROUTER_MODEL ?? '';
      if (!env.OPENROUTER_API_KEY) throw new Error('CODE_LLM_PROVIDER=openrouter needs OPENROUTER_API_KEY');
      if (!/^[\w.-]+\/[\w.-]+:free$/.test(model)) throw new Error('CODE_OPENROUTER_MODEL must be a free model ending in :free');
      return openrouter(env.OPENROUTER_API_KEY, model, fetchFn);
    }
    default: throw new Error('CODE_LLM_PROVIDER must be ollama, openrouter, or none');
  }
}
