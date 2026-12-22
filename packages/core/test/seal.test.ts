import { describe, expect, it } from 'vitest';
import {
  exportPublicJwk,
  exportReadingJwk,
  generateReadingKeyPair,
  generateSigningKeyPair,
  openSealed,
  readingKeyStatementText,
  sealFor,
  signCanonical,
  validateSealedShape,
  verifyCanonical,
  type SealRecipient,
} from '../src/index.js';

async function device(id: string) {
  const pair = await generateReadingKeyPair();
  const recipient: SealRecipient = { device_id: id, reading_key_jwk: await exportReadingJwk(pair.publicKey) };
  return { id, pair, recipient };
}

describe('sealing text for a person\'s own devices', () => {
  it('each listed device opens it, with the same context', async () => {
    const a = await device('phone-a');
    const b = await device('browser-b');
    const sealed = await sealFor([a.recipient, b.recipient], 'héllo 🌙 the plan is ready', 'ctx-1');
    expect(validateSealedShape(sealed)).toBe(true);
    expect(await openSealed(sealed, 'phone-a', a.pair.privateKey, 'ctx-1')).toBe('héllo 🌙 the plan is ready');
    expect(await openSealed(sealed, 'browser-b', b.pair.privateKey, 'ctx-1')).toBe('héllo 🌙 the plan is ready');
  });

  it('the sealed form does not contain the text', async () => {
    const a = await device('phone-a');
    const sealed = await sealFor([a.recipient], 'MARKER-PLAINTEXT-7781', 'ctx');
    expect(JSON.stringify(sealed)).not.toContain('MARKER-PLAINTEXT-7781');
    expect(JSON.stringify(sealed)).not.toContain(btoa('MARKER-PLAINTEXT-7781').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
  });

  it('a device that was not listed cannot open it, even claiming a listed id', async () => {
    const a = await device('phone-a');
    const stranger = await device('stranger');
    const sealed = await sealFor([a.recipient], 'secret', 'ctx');
    await expect(openSealed(sealed, 'stranger', stranger.pair.privateKey, 'ctx')).rejects.toThrow(/not sealed for this device/);
    await expect(openSealed(sealed, 'phone-a', stranger.pair.privateKey, 'ctx')).rejects.toThrow(/could not open/);
  });

  it('a different context, or any altered part, fails', async () => {
    const a = await device('phone-a');
    const sealed = await sealFor([a.recipient], 'secret', 'session-1|first-0');
    await expect(openSealed(sealed, 'phone-a', a.pair.privateKey, 'session-2|first-0')).rejects.toThrow();
    const flip = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
    await expect(openSealed({ ...sealed, ct: flip(sealed.ct) }, 'phone-a', a.pair.privateKey, 'session-1|first-0')).rejects.toThrow();
    await expect(openSealed({ ...sealed, iv: flip(sealed.iv) }, 'phone-a', a.pair.privateKey, 'session-1|first-0')).rejects.toThrow();
    await expect(
      openSealed({ ...sealed, to: [{ ...sealed.to[0]!, key: flip(sealed.to[0]!.key) }] }, 'phone-a', a.pair.privateKey, 'session-1|first-0'),
    ).rejects.toThrow();
    const other = await sealFor([a.recipient], 'other', 'session-1|first-0');
    await expect(openSealed({ ...sealed, epk: other.epk }, 'phone-a', a.pair.privateKey, 'session-1|first-0')).rejects.toThrow();
  });

  it('two sealings of the same text differ', async () => {
    const a = await device('phone-a');
    const one = await sealFor([a.recipient], 'same', 'ctx');
    const two = await sealFor([a.recipient], 'same', 'ctx');
    expect(one.ct).not.toBe(two.ct);
    expect(one.epk.x).not.toBe(two.epk.x);
  });

  it('refuses nobody, a repeated device, too many devices and a bad key', async () => {
    const a = await device('phone-a');
    await expect(sealFor([], 'x', 'ctx')).rejects.toThrow(TypeError);
    await expect(sealFor([a.recipient, a.recipient], 'x', 'ctx')).rejects.toThrow(TypeError);
    await expect(sealFor(Array.from({ length: 17 }, (_, i) => ({ ...a.recipient, device_id: `d${i}` })), 'x', 'ctx')).rejects.toThrow(TypeError);
    await expect(sealFor([{ device_id: 'bad', reading_key_jwk: { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' } }], 'x', 'ctx')).rejects.toThrow();
  });

  it('shape check refuses extra members, wrong sizes and oversized text', async () => {
    const a = await device('phone-a');
    const sealed = await sealFor([a.recipient], 'x', 'ctx');
    expect(validateSealedShape({ ...sealed, extra: 1 })).toBe(false);
    expect(validateSealedShape({ ...sealed, v: 2 })).toBe(false);
    expect(validateSealedShape({ ...sealed, iv: 'AAAA' })).toBe(false);
    expect(validateSealedShape({ ...sealed, to: [] })).toBe(false);
    expect(validateSealedShape({ ...sealed, to: [{ ...sealed.to[0]!, key: 'AAAA' }] })).toBe(false);
    expect(validateSealedShape({ ...sealed, to: [sealed.to[0]!, sealed.to[0]!] })).toBe(false);
    expect(validateSealedShape({ ...sealed, ct: 'A'.repeat(200_004) })).toBe(false);
    expect(validateSealedShape(null)).toBe(false);
  });

  it('a private reading key cannot be exported', async () => {
    const pair = await generateReadingKeyPair();
    expect(pair.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('jwk', pair.privateKey)).rejects.toThrow();
  });

  it('a device vouches for its reading key with its signing key', async () => {
    const signing = await generateSigningKeyPair();
    const reading = await generateReadingKeyPair();
    const statement = { device_id: 'phone-a', reading_key_jwk: await exportReadingJwk(reading.publicKey), issued_at: 1_800_000_000 };
    const text = readingKeyStatementText(statement);
    const sig = await signCanonical(text, signing.privateKey);
    const signingJwk = await exportPublicJwk(signing.publicKey);
    expect(await verifyCanonical(text, sig, signingJwk)).toBe(true);
    const swapped = await generateReadingKeyPair();
    const forged = readingKeyStatementText({ ...statement, reading_key_jwk: await exportReadingJwk(swapped.publicKey) });
    expect(await verifyCanonical(forged, sig, signingJwk)).toBe(false);
    expect(text).toContain('dashlamp-reading-key-v1');
  });
});
