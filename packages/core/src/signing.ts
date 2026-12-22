/** Signing on the phone and signature checks on the PC. */

import { canonicalJson } from './canonical.js';
import { payloadProblem, validateEnvelopeShape } from './envelope.js';
import { base64url, utf8 } from './encoding.js';
import { ECDSA_SHA256, importPublicJwk } from './keys.js';
import type { ReplyEnvelope, SignedReply } from './types.js';
import { isPlainObject } from './util.js';

const SIGNATURE_BYTES = 64;

/**
 * Signs an envelope on the phone. The signed bytes are UTF-8 of canonicalJson(envelope); the
 * signature is WebCrypto's raw 64-byte r || s, base64url without padding. Throws a TypeError for
 * an envelope that fails validateEnvelopeShape or payloadProblem, so a phone cannot send a reply
 * the PC would refuse for its shape. The returned envelope is a fresh copy of exactly what was signed.
 */
export async function signEnvelope(envelope: ReplyEnvelope, privateKey: CryptoKey): Promise<SignedReply> {
  if (!validateEnvelopeShape(envelope)) throw new TypeError('signEnvelope: envelope is malformed');
  const problem = payloadProblem(envelope);
  if (problem !== null) throw new TypeError(`signEnvelope: ${problem}`);
  const canonical = canonicalJson(envelope);
  const signature = await crypto.subtle.sign(ECDSA_SHA256, privateKey, utf8(canonical));
  return { envelope: JSON.parse(canonical) as ReplyEnvelope, signature: base64url.encode(new Uint8Array(signature)) };
}

/**
 * Signs the UTF-8 of an already-canonical string (a statement other than a reply, such as
 * notifyRegistrationText). Same signature format as signEnvelope.
 */
export async function signCanonical(canonical: string, privateKey: CryptoKey): Promise<string> {
  const signature = await crypto.subtle.sign(ECDSA_SHA256, privateKey, utf8(canonical));
  return base64url.encode(new Uint8Array(signature));
}

/**
 * Verifies `signature` over the UTF-8 of an already-canonical string with a public JWK.
 * Never throws: false for a bad key, a signature that is not exactly 64 bytes of strict
 * base64url, or a mismatch. ECDSA signatures are malleable ((r, s) and (r, n - s) both verify);
 * that is harmless here because replay protection keys on reply_id inside the signed bytes.
 */
export async function verifyCanonical(canonical: string, signature: string, jwk: unknown): Promise<boolean> {
  try {
    const sig = base64url.decode(signature);
    if (sig.length !== SIGNATURE_BYTES) return false;
    const key = await importPublicJwk(jwk);
    return await crypto.subtle.verify(ECDSA_SHA256, key, sig, utf8(canonical));
  } catch {
    return false;
  }
}

/**
 * True only if `signed` is `{ envelope, signature }` and the signature verifies over
 * canonicalJson(envelope) with `jwk`. Checks the signature alone, not the envelope's shape or
 * timing (verifyReply does all of that). Never throws; any malformed input gives false.
 */
export async function verifySignature(signed: unknown, jwk: unknown): Promise<boolean> {
  try {
    if (!isPlainObject(signed) || typeof signed['signature'] !== 'string') return false;
    return await verifyCanonical(canonicalJson(signed['envelope']), signed['signature'], jwk);
  } catch {
    return false;
  }
}
