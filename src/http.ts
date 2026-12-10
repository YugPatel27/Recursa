export const MAX_BODY_BYTES = 20_000;

export function checkAccess(req: Request, env: Record<string, string | undefined> = process.env): Response | null {
  const key = env.ACCESS_KEY;
  if (!key) return null;
  return req.headers.get('x-access-key') === key ? null : Response.json({ error: 'unauthorized' }, { status: 401 });
}

export function clientKey(req: Request): string {
  return (req.headers.get('x-forwarded-for')?.split(',')[0] || req.headers.get('x-real-ip') || 'anon').trim().slice(0, 64);
}

/** Reads a JSON body with a hard byte cap (streamed, so oversized bodies are cut off early). */
export async function readJsonBody(req: Request, max = MAX_BODY_BYTES): Promise<{ ok: true; json: any } | { ok: false; res: Response }> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  const tooBig = () => ({ ok: false as const, res: Response.json({ error: `request body too large (max ${max} bytes)` }, { status: 413 }) });
  if (declared > max) return tooBig();
  const reader = req.body?.getReader();
  if (!reader) return { ok: false, res: Response.json({ error: 'empty body' }, { status: 400 }) };
  const chunks: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return tooBig(); }
    chunks.push(value);
  }
  try { return { ok: true, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; }
  catch { return { ok: false, res: Response.json({ error: 'invalid JSON body' }, { status: 400 }) }; }
}
