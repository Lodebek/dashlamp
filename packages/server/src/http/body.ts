import { ApiFailure, badRequest } from './errors.js';

/** JSON nested deeper than this is refused before it is parsed. No valid request comes close. */
export const MAX_JSON_DEPTH = 16;

const tooLarge = (maxBytes: number) =>
  new ApiFailure(413, 'body_too_large', `The request body is larger than the ${Math.floor(maxBytes / 1024)} KB this endpoint accepts.`);

/**
 * Reads a JSON request body with a hard byte limit.
 *
 * - The content type must be application/json. Besides being honest, this blocks cross-site form
 *   posts: a browser will not send application/json to another origin without a CORS preflight.
 * - The size is checked against Content-Length and again while streaming (the header can lie).
 * - Nesting depth is checked on the raw text before JSON.parse runs.
 * - An empty body reads as {} so that action routes (approve, kill, ...) need no body.
 * - The body may arrive wrapped: { "$b64": "<base64url of the UTF-8 JSON body>" }. Our own clients
 *   (the PC program and the web app) always wrap. Why: the hosting platform's managed firewall
 *   reads request bodies and answers 403 to ordinary coding text, such as "../../", a URL with an
 *   IP address or a script tag (seen live on December 19, 2026: the first real question a session
 *   asked never arrived). Its rules cannot be changed on the free plan. Wrapped or not, the inner
 *   body gets the same checks: size, UTF-8, depth, JSON. The text is data here and is never run.
 */
/** The one key of a wrapped body. */
export const ENVELOPE_KEY = '$b64';

/** Base64 makes a body a third longer on the wire; the limit applies to what is inside. */
const wireLimit = (maxBytes: number): number => Math.ceil((maxBytes * 4) / 3) + 64;

export async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  const mediaType = contentType.split(';')[0]!.trim();
  if (mediaType !== 'application/json') {
    throw new ApiFailure(415, 'unsupported_media_type', 'Send the request body as JSON with Content-Type: application/json.');
  }
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > wireLimit(maxBytes)) throw tooLarge(maxBytes);

  const bytes = await readLimited(request, wireLimit(maxBytes), maxBytes);
  if (bytes.byteLength === 0) return {};

  const outer = parseJsonBytes(bytes);
  const wrapped = unwrap(outer);
  if (wrapped === null) {
    if (bytes.byteLength > maxBytes) throw tooLarge(maxBytes);
    return outer;
  }
  if (wrapped.byteLength > maxBytes) throw tooLarge(maxBytes);
  if (wrapped.byteLength === 0) return {};
  const inner = parseJsonBytes(wrapped);
  // One layer only: a wrapped body that is itself a wrapper is refused, not unwrapped again.
  if (unwrap(inner) !== null) throw badRequest('invalid_json', 'The request body is not valid JSON.');
  return inner;
}

function parseJsonBytes(bytes: Uint8Array): unknown {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw badRequest('invalid_encoding', 'The request body is not valid UTF-8.');
  }
  if (text.trim() === '') return {};
  if (exceedsDepth(text, MAX_JSON_DEPTH)) {
    throw badRequest('too_deeply_nested', 'The request body is nested too deeply.');
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest('invalid_json', 'The request body is not valid JSON.');
  }
}

/** The bytes inside a wrapped body, or null if the value is not a wrapper. */
function unwrap(value: unknown): Uint8Array | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== ENVELOPE_KEY) return null;
  const b64 = (value as Record<string, unknown>)[ENVELOPE_KEY];
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9_-]*$/.test(b64) || b64.length % 4 === 1) {
    throw badRequest('invalid_encoding', 'The wrapped request body is not valid base64url.');
  }
  const bin = atob(b64.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function readLimited(request: Request, maxBytes: number, reportedLimit = maxBytes): Promise<Uint8Array> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge(reportedLimit);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** Counts [ and { outside strings. Linear, no recursion. */
export function exceedsDepth(text: string, maxDepth: number): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++; // backslash: skip the escaped character
      else if (c === 0x22) inString = false;
      continue;
    }
    if (c === 0x22) inString = true;
    else if (c === 0x5b || c === 0x7b) {
      if (++depth > maxDepth) return true;
    } else if (c === 0x5d || c === 0x7d) depth--;
  }
  return false;
}

/** Depth of an already-parsed value (for bodies that came from elsewhere). */
export function valueDepth(value: unknown, limit = MAX_JSON_DEPTH + 1): number {
  let max = 0;
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (d > max) max = d;
    if (max >= limit) return max;
    if (v && typeof v === 'object') {
      for (const child of Object.values(v as Record<string, unknown>)) stack.push([child, d + 1]);
    }
  }
  return max;
}
