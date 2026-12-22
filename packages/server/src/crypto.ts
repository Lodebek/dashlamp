import { toHex, utf8 } from '@dashlamp/core';

/**
 * What the server stores for a pairing code: HMAC-SHA256(TOKEN_PEPPER, "pairing-code:" + code_hash).
 *
 * The PC sends code_hash = sha256(code) as the contract says. A code has only about 39.6 bits, so a
 * bare SHA-256 of it could be reversed by anyone who reads the table. Keying it with the server
 * secret means a copy of the database alone is not enough to approve someone else's PC.
 */
export async function pairingCodeKey(pepper: string, codeHash: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', utf8(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(`pairing-code:${codeHash}`))));
}
