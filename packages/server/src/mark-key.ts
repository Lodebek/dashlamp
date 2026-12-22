/**
 * The key that lets an account's own devices read its change counter (see data/marks.ts and the
 * migration that creates account_marks).
 *
 * The key is not a token: it only lets its holder read one whole number. It is made from the
 * account id and a keyed hash of it, so the server can tell a key it issued from a guessed one
 * without touching the database. That matters: a stranger must not be able to wake the database,
 * or fill the cache, by asking for made-up keys.
 */
import { toHex, utf8 } from '@dashlamp/core';

const KEY_SHAPE = /^([A-Za-z0-9_-]{1,200})\.([0-9a-f]{32})$/;

/** The request header in which a client says what it last read from the cached counter. */
export const MARK_HEADER = 'x-dashlamp-mark';

const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

async function keyedHash(pepper: string, ownerId: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', utf8(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(`account-mark:${ownerId}`)))).slice(0, 32);
}

/** The key an account's own devices use to read its counter. */
export async function markKeyFor(ownerId: string, pepper: string): Promise<string> {
  return `${b64url(utf8(ownerId))}.${await keyedHash(pepper, ownerId)}`;
}

/** The account a key was issued for, or null for anything this server did not issue. No database. */
export async function ownerFromMarkKey(key: string, pepper: string): Promise<string | null> {
  const m = KEY_SHAPE.exec(key);
  if (!m) return null;
  let ownerId: string;
  try {
    ownerId = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(m[1]!, 'base64url'));
  } catch {
    return null;
  }
  if (ownerId.length === 0 || b64url(utf8(ownerId)) !== m[1]) return null;
  const want = await keyedHash(pepper, ownerId);
  // Compare without stopping at the first difference.
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[2]!.charCodeAt(i);
  return diff === 0 ? ownerId : null;
}

/** What a client says it last read from the cached counter, or null if it did not say. */
export function clientMark(request: Request): number | null {
  const raw = request.headers.get(MARK_HEADER);
  if (raw === null || !/^\d{1,15}$/.test(raw)) return null;
  return Number(raw);
}
