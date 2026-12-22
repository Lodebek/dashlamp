/** Pairing a PC by short code: no keys copied by hand. */

import { base64url, randomBytes } from './encoding.js';

/** 31 characters with no look-alikes (no I, L, O, 0 or 1). */
export const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 8;

/** Largest multiple of the alphabet size that fits in a byte; bytes at or above it are discarded. */
const UNBIASED_LIMIT = 256 - (256 % PAIRING_ALPHABET.length);
const CODE_RE = new RegExp(`^[${PAIRING_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`);
/** Whitespace and the dashes phones like to substitute for a hyphen. */
const SEPARATORS_RE = /[\s\-\u2010-\u2015\u2212]/g;

/**
 * A fresh 8-character code from PAIRING_ALPHABET, about 39.6 bits. Uses rejection sampling, so
 * every character is exactly uniform (no modulo bias). Returned unformatted; this normalized
 * form is what both sides hash for `code_hash`.
 */
export function generatePairingCode(): string {
  let code = '';
  while (code.length < PAIRING_CODE_LENGTH) {
    for (const b of randomBytes(16)) {
      if (b >= UNBIASED_LIMIT) continue;
      code += PAIRING_ALPHABET.charAt(b % PAIRING_ALPHABET.length);
      if (code.length === PAIRING_CODE_LENGTH) break;
    }
  }
  return code;
}

/**
 * The normalized code for whatever a person typed: uppercased, with spaces and dashes removed.
 * Returns null unless the result is exactly 8 characters from PAIRING_ALPHABET.
 */
export function normalizePairingCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64) return null;
  const code = input.toUpperCase().replace(SEPARATORS_RE, '');
  return CODE_RE.test(code) ? code : null;
}

/** Display form `XXXX-XXXX`. Accepts any input normalizePairingCode accepts; throws a TypeError otherwise. */
export function formatPairingCode(code: string): string {
  const normalized = normalizePairingCode(code);
  if (normalized === null) throw new TypeError('formatPairingCode: not a valid pairing code');
  return `${normalized.slice(0, 4)}-${normalized.slice(4)}`;
}

/** The PC's poll secret: 32 random bytes as base64url (43 characters). The server stores only its SHA-256. */
export function generatePollSecret(): string {
  return base64url.encode(randomBytes(32));
}
