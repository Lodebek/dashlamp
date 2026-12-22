import { describe, expect, it } from 'vitest';
import { base64url, checkToken, hashToken, mintToken, sha256Hex, utf8, type TokenScope } from '../src/index.js';

const PEPPER = 'test-pepper-0123456789-abcdefghijklmnop';
const OTHER_PEPPER = 'other-pepper-0123456789-abcdefghijklmno';
const NOW = 1_800_000_000;
const PC_TOKEN_RE = /^dlm_pc_[0-9a-f]{16}_[A-Za-z0-9_-]{43}_[A-Za-z0-9_-]{12}$/;

/** Computes a mac the way the contract describes, so tests can forge well-mac'd but otherwise wrong tokens. */
async function macFor(body: string, pepper = PEPPER): Promise<string> {
  const key = await crypto.subtle.importKey('raw', utf8(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64url.encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(body)))).slice(0, 12);
}

/** A different character of the same kind, so a mutation keeps the token's shape where possible. */
function mutateChar(c: string): string {
  if (/[0-9a-f]/.test(c)) return c === 'a' ? 'b' : 'a';
  if (/[A-Za-z0-9_-]/.test(c)) return c === 'Q' ? 'R' : 'Q';
  return 'Q';
}

describe('mintToken and checkToken', () => {
  it.each<TokenScope>(['pc', 'mcp'])('round-trips a %s token', async (scope) => {
    const minted = await mintToken({ scope, pepper: PEPPER });
    expect(minted.token.startsWith(`dlm_${scope}_${minted.keyId}_`)).toBe(true);
    expect(minted.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(minted.tokenHash).toBe(await sha256Hex(minted.token));
    expect(await checkToken(minted.token, PEPPER, NOW)).toEqual({ scope, key_id: minted.keyId });
  });

  it('round-trips a demo token with its expiry', async () => {
    const expiresAt = NOW + 3600;
    const minted = await mintToken({ scope: 'demo', pepper: PEPPER, expiresAt });
    expect(minted.token.startsWith(`dlm_demo_${minted.keyId}_${expiresAt.toString(36)}_`)).toBe(true);
    expect(await checkToken(minted.token, PEPPER, NOW)).toEqual({ scope: 'demo', key_id: minted.keyId, expires_at: expiresAt });
  });

  it('parses by position, so underscores inside the secret and mac never confuse it', async () => {
    let underscores = 0;
    for (let i = 0; i < 300; i++) {
      const { token, keyId } = await mintToken({ scope: 'pc', pepper: PEPPER });
      expect(token).toMatch(PC_TOKEN_RE);
      // Secret (43 characters after "dlm_pc_<keyId>_") plus mac (last 12), separators excluded.
      if ((token.slice(24, 67) + token.slice(-12)).includes('_')) underscores++;
      expect(await checkToken(token, PEPPER, NOW)).toEqual({ scope: 'pc', key_id: keyId });
    }
    // 55 random base64url characters contain an underscore about 58% of the time.
    expect(underscores).toBeGreaterThan(100);
  });

  it('rejects a token checked with another pepper', async () => {
    const { token } = await mintToken({ scope: 'pc', pepper: PEPPER });
    expect(await checkToken(token, OTHER_PEPPER, NOW)).toBeNull();
  });

  it.each<TokenScope>(['pc', 'demo'])('rejects every single-character mutation of a %s token', async (scope) => {
    const { token } = await mintToken({ scope, pepper: PEPPER, ...(scope === 'demo' ? { expiresAt: NOW + 3600 } : {}) });
    for (let i = 0; i < token.length; i++) {
      const mutated = token.slice(0, i) + mutateChar(token.charAt(i)) + token.slice(i + 1);
      expect(mutated).not.toBe(token);
      expect(await checkToken(mutated, PEPPER, NOW)).toBeNull();
    }
  });

  it('rejects each class of mutation by name', async () => {
    const { token } = await mintToken({ scope: 'pc', pepper: PEPPER });
    const keyIdStart = 'dlm_pc_'.length;
    const secretStart = keyIdStart + 17;
    const macStart = token.length - 12;
    const swap = (i: number) => token.slice(0, i) + mutateChar(token.charAt(i)) + token.slice(i + 1);
    const variants = {
      prefix: `adx${token.slice(3)}`,
      scope: token.replace('dlm_pc_', 'dlm_mcp_'),
      keyId: swap(keyIdStart + 3),
      separator: `${token.slice(0, keyIdStart + 16)}-${token.slice(keyIdStart + 17)}`,
      secret: swap(secretStart + 20),
      mac: swap(macStart + 5),
      truncated: token.slice(0, -1),
      extended: `${token}A`,
      padded: ` ${token}`,
      uppercased: token.toUpperCase(),
    };
    for (const [label, value] of Object.entries(variants)) {
      expect([label, await checkToken(value, PEPPER, NOW)]).toEqual([label, null]);
    }
  });

  it('rejects a well-mac\'d token with an unknown scope or a non-canonical expiry', async () => {
    const secret = 'A'.repeat(43);
    const badScope = `dlm_admin_0123456789abcdef_${secret}`;
    expect(await checkToken(`${badScope}_${await macFor(badScope)}`, PEPPER, NOW)).toBeNull();
    const leadingZero = `dlm_demo_0123456789abcdef_0${(NOW + 60).toString(36)}_${secret}`;
    expect(await checkToken(`${leadingZero}_${await macFor(leadingZero)}`, PEPPER, NOW)).toBeNull();
    const canonical = `dlm_demo_0123456789abcdef_${(NOW + 60).toString(36)}_${secret}`;
    expect(await checkToken(`${canonical}_${await macFor(canonical)}`, PEPPER, NOW)).toEqual({
      scope: 'demo',
      key_id: '0123456789abcdef',
      expires_at: NOW + 60,
    });
  });

  it('enforces demo expiry: valid until the second before expires_at', async () => {
    const expiresAt = NOW + 100;
    const { token } = await mintToken({ scope: 'demo', pepper: PEPPER, expiresAt });
    expect(await checkToken(token, PEPPER, expiresAt - 1)).not.toBeNull();
    expect(await checkToken(token, PEPPER, expiresAt)).toBeNull();
    expect(await checkToken(token, PEPPER, expiresAt + 1)).toBeNull();
  });

  it('returns null for junk without throwing', async () => {
    for (const junk of [undefined, null, 42, {}, '', 'dlm_', 'Bearer dlm_pc_x', 'dlm_pc_' + 'a'.repeat(200)]) {
      expect(await checkToken(junk, PEPPER, NOW)).toBeNull();
    }
  });

  it('throws for a pepper shorter than 32 characters', async () => {
    const short = 'x'.repeat(31);
    await expect(mintToken({ scope: 'pc', pepper: short })).rejects.toThrow(RangeError);
    await expect(checkToken('dlm_pc_x', short, NOW)).rejects.toThrow(RangeError);
    await expect(mintToken({ scope: 'pc', pepper: 'x'.repeat(32) })).resolves.toBeDefined();
  });

  it('refuses inconsistent mint options', async () => {
    await expect(mintToken({ scope: 'demo', pepper: PEPPER })).rejects.toThrow(RangeError);
    await expect(mintToken({ scope: 'demo', pepper: PEPPER, expiresAt: 0 })).rejects.toThrow(RangeError);
    await expect(mintToken({ scope: 'demo', pepper: PEPPER, expiresAt: 1.5 })).rejects.toThrow(RangeError);
    await expect(mintToken({ scope: 'pc', pepper: PEPPER, expiresAt: NOW })).rejects.toThrow(RangeError);
    await expect(mintToken({ scope: 'root' as TokenScope, pepper: PEPPER })).rejects.toThrow(RangeError);
  });

  it('mints a different token every time', async () => {
    const a = await mintToken({ scope: 'pc', pepper: PEPPER });
    const b = await mintToken({ scope: 'pc', pepper: PEPPER });
    expect(a.token).not.toBe(b.token);
    expect(a.keyId).not.toBe(b.keyId);
  });
});

describe('hashToken', () => {
  it('is SHA-256 hex of the token, stable across calls', async () => {
    const { token, tokenHash } = await mintToken({ scope: 'mcp', pepper: PEPPER });
    expect(await hashToken(token)).toBe(tokenHash);
    expect(await hashToken(token)).toBe(await hashToken(token));
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
