/**
 * A PC's own keys. Each PC makes a signing pair (ECDSA P-256) and an opening pair (ECDH P-256) and
 * publishes the public halves. The cloud carries them, so it could carry others: a device uses a
 * PC's keys only after its person has compared the short code of the keys the device received with
 * the code the PC itself shows, and said they match. From then on the device holds them ("pinned")
 * and refuses any others.
 */
import { canonicalJson } from './canonical.js';
import { toHex, utf8 } from './encoding.js';
import { parsePublicJwk } from './keys.js';
import type { Sealed } from './seal.js';
import { PRODUCT, type PublicKeyJwk } from './types.js';
import { isPlainObject } from './util.js';

export const PC_KEYS_PURPOSE = `${PRODUCT.slug}-pc-keys-v1`;
export const PC_SIGNED_PURPOSE = `${PRODUCT.slug}-pc-signature-v1`;
export const START_TEXT_PURPOSE = `${PRODUCT.slug}-start-text-v1`;

export interface PcPublicKeys {
  signing_jwk: PublicKeyJwk;
  opening_jwk: PublicKeyJwk;
}

/** Exactly two public P-256 keys, or null. */
export function parsePcKeys(x: unknown): PcPublicKeys | null {
  if (!isPlainObject(x) || Object.keys(x).sort().join() !== 'opening_jwk,signing_jwk') return null;
  const signing = parsePublicJwk(x['signing_jwk']);
  const opening = parsePublicJwk(x['opening_jwk']);
  return signing && opening ? { signing_jwk: signing, opening_jwk: opening } : null;
}

const point = (k: PublicKeyJwk) => ({ crv: k.crv, kty: k.kty, x: k.x, y: k.y });

/** The short code both ends show for a PC's two keys: five groups of four hex digits. */
export async function pcKeyCode(keys: PcPublicKeys): Promise<string> {
  const text = canonicalJson({ purpose: PC_KEYS_PURPOSE, signing: point(keys.signing_jwk), opening: point(keys.opening_jwk) });
  const h = toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text)), 0, 10));
  return [0, 4, 8, 12, 16].map((i) => h.slice(i, i + 4)).join('-');
}

/**
 * What a PC signs for a page or a list it uploads: the sealed text together with the context it was
 * sealed under (which names the session, the PC and the position), so neither can be moved or swapped.
 */
export function pcSignedText(kind: 'conversation' | 'made-list', context: string, sealed: Sealed): string {
  return canonicalJson({ purpose: PC_SIGNED_PURPOSE, kind, context, sealed });
}

/** What the words of a start request are sealed under (the PC is the only reader). */
export function startTextContext(c: { request_id: string; device_id: string; pc_device_id: string; folder_id: string }): string {
  return canonicalJson({ purpose: START_TEXT_PURPOSE, request_id: c.request_id, device_id: c.device_id, pc_device_id: c.pc_device_id, folder_id: c.folder_id });
}
