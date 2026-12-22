/**
 * Bearer tokens: `dlm_<scope>_<keyId>_<secret>_<mac>`, and for demo tokens
 * `dlm_demo_<keyId>_<expBase36>_<secret>_<mac>`.
 *
 * keyId is 16 hex digits; secret is 32 random bytes as base64url (43 characters); mac is the
 * first 12 characters of base64url(HMAC-SHA256(pepper, everything before the mac's separator)).
 * Because base64url itself contains `_`, a token is parsed by position (fixed field lengths),
 * never by splitting on underscores. The mac lets the server throw junk away without touching
 * the database; the database stores only sha256(token).
 */

import { base64url, randomBytes, sha256Hex, toHex, utf8 } from './encoding.js';
import { PRODUCT, type ParsedToken, type TokenScope, type UnixSeconds } from './types.js';
import { timingSafeEqual } from './util.js';

/** Shortest pepper mintToken and checkToken accept. */
export const MIN_PEPPER_CHARS = 32;

const SECRET_BYTES = 32;
const MAC_CHARS = 12;
const MAX_TOKEN_CHARS = 128;
const PREFIX = PRODUCT.tokenPrefix;
const B64 = '[A-Za-z0-9_-]';
/** Groups: 1 scope (pc|mcp), 2 keyId, 3 demo keyId, 4 demo expiry (base36). The secret and mac are not captured. */
const TOKEN_RE = new RegExp(
  `^${PREFIX}_(?:(pc|mcp)_([0-9a-f]{16})|demo_([0-9a-f]{16})_([0-9a-z]{1,11}))_${B64}{43}_${B64}{${MAC_CHARS}}$`,
);

export interface MintTokenOptions {
  scope: TokenScope;
  /** Server secret (TOKEN_PEPPER), at least MIN_PEPPER_CHARS characters. */
  pepper: string;
  /** Required for 'demo' tokens and refused for the others. */
  expiresAt?: UnixSeconds;
}

export interface MintedToken {
  /** The plaintext token. Show it once; never store it. */
  token: string;
  keyId: string;
  /** sha256(token) in hex: what the database stores. */
  tokenHash: string;
}

function assertPepper(pepper: string): void {
  if (typeof pepper !== 'string' || pepper.length < MIN_PEPPER_CHARS) {
    throw new RangeError(`token pepper must be at least ${MIN_PEPPER_CHARS} characters`);
  }
}

async function macFor(body: string, pepper: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', utf8(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, utf8(body));
  return base64url.encode(new Uint8Array(sig)).slice(0, MAC_CHARS);
}

/**
 * Creates a token with a fresh random keyId and secret. Throws a RangeError for a short pepper,
 * a demo token without a positive integer `expiresAt`, a non-demo token with one, or an unknown scope.
 */
export async function mintToken(options: MintTokenOptions): Promise<MintedToken> {
  const { scope, pepper, expiresAt } = options;
  assertPepper(pepper);
  if (scope !== 'pc' && scope !== 'mcp' && scope !== 'demo') throw new RangeError('mintToken: unknown scope');
  const keyId = toHex(randomBytes(8));
  const secret = base64url.encode(randomBytes(SECRET_BYTES));
  let body: string;
  if (scope === 'demo') {
    if (expiresAt === undefined || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) {
      throw new RangeError('mintToken: a demo token needs a positive integer expiresAt');
    }
    body = `${PREFIX}_demo_${keyId}_${expiresAt.toString(36)}_${secret}`;
  } else {
    if (expiresAt !== undefined) throw new RangeError('mintToken: only demo tokens carry an expiry');
    body = `${PREFIX}_${scope}_${keyId}_${secret}`;
  }
  const token = `${body}_${await macFor(body, pepper)}`;
  return { token, keyId, tokenHash: await sha256Hex(token) };
}

/**
 * Checks a presented token without any database call. Returns the parsed scope and key id, plus
 * the expiry for demo tokens, or null if the format is wrong, the mac does not match (compared in
 * constant time), or a demo token's expiry is not after `now`. Throws a RangeError only for a
 * short pepper (a server misconfiguration, not bad input).
 */
export async function checkToken(token: unknown, pepper: string, now: UnixSeconds): Promise<ParsedToken | null> {
  assertPepper(pepper);
  if (typeof token !== 'string' || token.length > MAX_TOKEN_CHARS) return null;
  const m = TOKEN_RE.exec(token);
  if (!m) return null;
  const body = token.slice(0, -(MAC_CHARS + 1));
  const mac = token.slice(-MAC_CHARS);
  if (!timingSafeEqual(mac, await macFor(body, pepper))) return null;
  if (m[1] !== undefined && m[2] !== undefined) {
    return { scope: m[1] as 'pc' | 'mcp', key_id: m[2] };
  }
  const keyId = m[3];
  const exp36 = m[4];
  if (keyId === undefined || exp36 === undefined) return null;
  const expiresAt = parseInt(exp36, 36);
  // Canonical base36 only (no leading zeros), within the safe integer range.
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0 || expiresAt.toString(36) !== exp36) return null;
  if (now >= expiresAt) return null;
  return { scope: 'demo', key_id: keyId, expires_at: expiresAt };
}

/** sha256(token) as 64 lowercase hex digits: the only form a token is stored in. */
export async function hashToken(token: string): Promise<string> {
  return sha256Hex(token);
}
