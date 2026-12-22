/** Phone and tablet signing keys: ECDSA P-256 through WebCrypto. */

import { canonicalJson } from './canonical.js';
import { base64url, toHex, utf8 } from './encoding.js';
import type { PublicKeyJwk } from './types.js';
import { definedKeys, isPlainObject } from './util.js';

const ECDSA_P256: EcKeyGenParams & EcKeyImportParams = { name: 'ECDSA', namedCurve: 'P-256' };
/** Sign and verify parameters for every signature in this package. */
export const ECDSA_SHA256: EcdsaParams = { name: 'ECDSA', hash: 'SHA-256' };

const JWK_KEYS: ReadonlySet<string> = new Set(['kty', 'crv', 'x', 'y', 'ext', 'key_ops']);
const P256_COORDINATE_BYTES = 32;

function isCoordinate(x: unknown): x is string {
  if (typeof x !== 'string') return false;
  try {
    return base64url.decode(x).length === P256_COORDINATE_BYTES;
  } catch {
    return false;
  }
}

/**
 * Strictly validates a public P-256 JWK and returns exactly `{ kty, crv, x, y }`, or null.
 * Refuses unknown members (a private `d` above all), any curve but P-256, coordinates that are
 * not canonical base64url of 32 bytes, and `key_ops` other than `verify`.
 */
export function parsePublicJwk(jwk: unknown): PublicKeyJwk | null {
  if (!isPlainObject(jwk)) return null;
  if (!definedKeys(jwk).every((k) => JWK_KEYS.has(k))) return null;
  if (jwk['kty'] !== 'EC' || jwk['crv'] !== 'P-256') return null;
  if (!isCoordinate(jwk['x']) || !isCoordinate(jwk['y'])) return null;
  const ext = jwk['ext'];
  if (ext !== undefined && typeof ext !== 'boolean') return null;
  const ops = jwk['key_ops'];
  if (ops !== undefined && !(Array.isArray(ops) && ops.every((op) => op === 'verify'))) return null;
  return { kty: 'EC', crv: 'P-256', x: jwk['x'], y: jwk['y'] };
}

/**
 * Creates a new signing key pair. The private key is non-extractable: it can sign but its bytes
 * can never be read back, so it cannot leave the browser profile that made it.
 */
export async function generateSigningKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDSA_P256, false, ['sign', 'verify']);
}

/** Exports the public half as exactly `{ kty, crv, x, y }`. Throws a TypeError if it is not a P-256 public key. */
export async function exportPublicJwk(publicKey: CryptoKey): Promise<PublicKeyJwk> {
  if (publicKey.type !== 'public') throw new TypeError('exportPublicJwk: not a public key');
  const parsed = parsePublicJwk(await crypto.subtle.exportKey('jwk', publicKey));
  if (!parsed) throw new TypeError('exportPublicJwk: not an ECDSA P-256 public key');
  return parsed;
}

/**
 * Imports a public key for verifying. Validates the JWK strictly first (see parsePublicJwk) and
 * throws a TypeError if it is not a P-256 public key; WebCrypto then rejects points not on the curve.
 */
export async function importPublicJwk(jwk: unknown): Promise<CryptoKey> {
  const parsed = parsePublicJwk(jwk);
  if (!parsed) throw new TypeError('importPublicJwk: not a valid ECDSA P-256 public key JWK');
  return crypto.subtle.importKey('jwk', { ...parsed, ext: true }, ECDSA_P256, true, ['verify']);
}

/**
 * The short fingerprint both screens show for a human to compare: SHA-256 over
 * canonicalJson({ crv, kty, x, y }), first 10 bytes, as five dash-separated groups of four hex
 * digits (`a1b2-c3d4-e5f6-0718-293a`). Ignores `ext` and `key_ops`, so it identifies the key
 * alone. Throws a TypeError for an invalid JWK.
 */
export async function fingerprint(jwk: unknown): Promise<string> {
  const p = parsePublicJwk(jwk);
  if (!p) throw new TypeError('fingerprint: not a valid ECDSA P-256 public key JWK');
  const digest = await crypto.subtle.digest('SHA-256', utf8(canonicalJson({ crv: p.crv, kty: p.kty, x: p.x, y: p.y })));
  const h = toHex(new Uint8Array(digest, 0, 10));
  return [0, 4, 8, 12, 16].map((i) => h.slice(i, i + 4)).join('-');
}
