import { LLM } from './types';

const MAX_PROMPT = 8_000;
const MAX_CODE = 10_000;

export type CodeMode = 'build' | 'review';

export function codePrompt(mode: CodeMode, prompt: string, code: string): string {
  if (mode === 'build') {
    return [
      'You are RECURSA, a careful software project builder and pair programmer.',
      'Help the user implement their project in a way they can understand and continue themselves.',
      'Never claim to have edited files or run commands. Give file paths, complete code for new or changed files, setup steps, and focused tests.',
      'State assumptions briefly and ask a question only if a missing detail blocks a useful implementation; otherwise choose a sensible default.',
      `Project request:\n${prompt}`,
      code ? `Existing project context or code:\n${code}` : '',
    ].filter(Boolean).join('\n\n');
  }
  return [
    'You are RECURSA, a meticulous software code reviewer.',
    'Review the submitted code for concrete correctness, reliability, and security defects.',
    'Report only actionable findings, ordered by severity. Include file and line references when available, explain the impact, and suggest a focused fix.',
    'Do not claim to execute the code. If there are no actionable findings, say so and mention any important testing limitations.',
    `Review request:\n${prompt}`,
    `Code to review:\n${code}`,
  ].join('\n\n');
}

export function validateCodeRequest(body: unknown):
  | { ok: true; mode: CodeMode; prompt: string; code: string }
  | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'body must be a JSON object' };
  const b = body as Record<string, unknown>;
  if (b.mode !== 'build' && b.mode !== 'review') return { ok: false, error: 'mode must be build or review' };
  if (b.prompt !== undefined && typeof b.prompt !== 'string') return { ok: false, error: 'project request must be text' };
  const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
  if (b.mode === 'build' && !prompt) return { ok: false, error: 'project request is required' };
  if (prompt.length > MAX_PROMPT) return { ok: false, error: `project request must be at most ${MAX_PROMPT} characters` };
  if (b.code !== undefined && typeof b.code !== 'string') return { ok: false, error: 'code must be text' };
  const code = typeof b.code === 'string' ? b.code : '';
  if (code.length > MAX_CODE) return { ok: false, error: `code must be at most ${MAX_CODE} characters` };
  if (b.mode === 'review' && !code.trim()) return { ok: false, error: 'paste code to review' };
  return { ok: true, mode: b.mode, prompt: prompt || 'Review this code for correctness, reliability, and security.', code };
}

export function generateCodeAssistantResponse(llm: LLM, mode: CodeMode, prompt: string, code: string): Promise<string> {
  return llm.complete(codePrompt(mode, prompt, code));
}
