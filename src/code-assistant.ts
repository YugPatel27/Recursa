import { LLM } from './types';

const MAX_PROMPT = 8_000;
const MAX_CODE = 10_000;

export type CodeMode = 'build' | 'debug' | 'test' | 'explain' | 'review';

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
  if (mode === 'debug') {
    return [
      'You are RECURSA, a careful debugging partner.',
      'Diagnose the most likely root cause from the evidence provided. Separate observed facts from hypotheses, and do not invent runtime results.',
      'Suggest a focused fix with file paths and complete changed code where possible. Explain how to verify the fix and what additional information would narrow the diagnosis if the evidence is insufficient.',
      `Problem and expected behavior:\n${prompt}`,
      code ? `Relevant code, error output, or project context:\n${code}` : '',
    ].filter(Boolean).join('\n\n');
  }
  if (mode === 'test') {
    return [
      'You are RECURSA, a thoughtful software testing partner.',
      'Propose focused tests for the requested behavior, prioritizing meaningful edge cases and regressions over implementation details.',
      'Follow the testing framework and conventions shown in the project context. If none are provided, state your assumption. Never claim to have run tests.',
      'Include file paths, complete test code, and concise instructions for running the tests.',
      `Behavior to test:\n${prompt}`,
      code ? `Relevant implementation or project context:\n${code}` : '',
    ].filter(Boolean).join('\n\n');
  }
  if (mode === 'explain') {
    return [
      'You are RECURSA, a clear and precise code educator.',
      'Explain what the submitted code does, how its important data and control flow work, and any relevant assumptions or edge cases. Tailor the explanation to the requested focus.',
      'Ground the explanation in the code provided. Do not claim to execute the code or infer behavior that is not supported by it.',
      `Requested focus:\n${prompt || 'Explain this code clearly, including its main flow and any important edge cases.'}`,
      `Code to explain:\n${code}`,
    ].join('\n\n');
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
  if (b.mode !== 'build' && b.mode !== 'debug' && b.mode !== 'test' && b.mode !== 'explain' && b.mode !== 'review')
    return { ok: false, error: 'mode must be build, debug, test, explain, or review' };
  if (b.prompt !== undefined && typeof b.prompt !== 'string') return { ok: false, error: 'project request must be text' };
  const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
  if ((b.mode === 'build' || b.mode === 'debug' || b.mode === 'test') && !prompt)
    return { ok: false, error: 'a request is required for build, debug, and test modes' };
  if (prompt.length > MAX_PROMPT) return { ok: false, error: `project request must be at most ${MAX_PROMPT} characters` };
  if (b.code !== undefined && typeof b.code !== 'string') return { ok: false, error: 'code must be text' };
  const code = typeof b.code === 'string' ? b.code : '';
  if (code.length > MAX_CODE) return { ok: false, error: `code must be at most ${MAX_CODE} characters` };
  if ((b.mode === 'review' || b.mode === 'explain') && !code.trim())
    return { ok: false, error: b.mode === 'review' ? 'paste code to review' : 'paste code to explain' };
  return {
    ok: true,
    mode: b.mode,
    prompt: prompt || (b.mode === 'review' ? 'Review this code for correctness, reliability, and security.' : ''),
    code,
  };
}

export function generateCodeAssistantResponse(llm: LLM, mode: CodeMode, prompt: string, code: string): Promise<string> {
  return llm.complete(codePrompt(mode, prompt, code));
}
