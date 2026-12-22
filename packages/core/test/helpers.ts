/** Shared fixtures for the tests. */

import {
  base64url,
  canonicalJson,
  exportPublicJwk,
  generateSigningKeyPair,
  utf8,
  uuid,
  type PublicKeyJwk,
  type ReplyEnvelope,
} from '../src/index.js';

/** A fixed "now" for the PC clock in tests. */
export const NOW = 1_800_000_000;

export interface Phone {
  deviceId: string;
  keys: CryptoKeyPair;
  jwk: PublicKeyJwk;
}

export async function makePhone(): Promise<Phone> {
  const keys = await generateSigningKeyPair();
  return { deviceId: uuid(), keys, jwk: await exportPublicJwk(keys.publicKey) };
}

/** A well-formed wait_digest for tests that do not check it against a wait. */
export const ANY_DIGEST = 'ab'.repeat(32);

/** A valid 'reply' envelope; override any member. wait_digest defaults to ANY_DIGEST. */
export function makeEnvelope(
  ids: { device_id: string; pc_device_id: string; session_id: string; wait_event_id: string; wait_digest?: string },
  overrides: Partial<ReplyEnvelope> = {},
): ReplyEnvelope {
  return {
    v: 1,
    reply_id: uuid(),
    wait_digest: ANY_DIGEST,
    ...ids,
    action: 'reply',
    payload: { text: 'Yes, go ahead and run the migration.' },
    issued_at: NOW - 5,
    expires_at: NOW + 300,
    ...overrides,
  };
}

/** Signs anything canonicalJson accepts, with no validation, exactly as signEnvelope would sign a valid envelope. */
export async function signRaw(envelope: unknown, privateKey: CryptoKey): Promise<{ envelope: unknown; signature: string }> {
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, utf8(canonicalJson(envelope)));
  return { envelope, signature: base64url.encode(new Uint8Array(sig)) };
}

/** Deterministic pseudo-random generator (mulberry32) for reproducible randomized tests. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
