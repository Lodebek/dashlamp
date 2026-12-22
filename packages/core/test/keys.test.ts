import { beforeAll, describe, expect, it } from 'vitest';
import {
  base64url,
  canonicalJson,
  exportPublicJwk,
  fingerprint,
  generateSigningKeyPair,
  importPublicJwk,
  parsePublicJwk,
  sha256Hex,
  signEnvelope,
  uuid,
  verifySignature,
  type PublicKeyJwk,
  type ReplyEnvelope,
} from '../src/index.js';
import { makeEnvelope, makePhone, signRaw, type Phone } from './helpers.js';

let phone: Phone;
let other: Phone;
let ids: { device_id: string; pc_device_id: string; session_id: string; wait_event_id: string };

beforeAll(async () => {
  phone = await makePhone();
  other = await makePhone();
  ids = { device_id: phone.deviceId, pc_device_id: uuid(), session_id: uuid(), wait_event_id: uuid() };
});

describe('generateSigningKeyPair', () => {
  it('makes an ECDSA P-256 pair whose private key cannot be exported', async () => {
    const { privateKey, publicKey } = await generateSigningKeyPair();
    expect(privateKey.extractable).toBe(false);
    expect(privateKey.algorithm).toMatchObject({ name: 'ECDSA', namedCurve: 'P-256' });
    expect(privateKey.usages).toEqual(['sign']);
    expect(publicKey.usages).toEqual(['verify']);
    await expect(crypto.subtle.exportKey('jwk', privateKey)).rejects.toThrow();
    await expect(crypto.subtle.exportKey('pkcs8', privateKey)).rejects.toThrow();
  });
});

describe('exportPublicJwk', () => {
  it('returns exactly kty, crv, x and y, with 32-byte coordinates', () => {
    expect(Object.keys(phone.jwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(phone.jwk.kty).toBe('EC');
    expect(phone.jwk.crv).toBe('P-256');
    expect(base64url.decode(phone.jwk.x).length).toBe(32);
    expect(base64url.decode(phone.jwk.y).length).toBe(32);
  });

  it('refuses a private key', async () => {
    const extractable = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    await expect(exportPublicJwk(extractable.privateKey)).rejects.toThrow(TypeError);
  });

  it('refuses a key on another curve', async () => {
    const p384 = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, false, ['sign', 'verify']);
    await expect(exportPublicJwk(p384.publicKey)).rejects.toThrow(TypeError);
  });
});

describe('parsePublicJwk and importPublicJwk', () => {
  it('accepts a WebCrypto export with ext and key_ops, and normalizes to four members', async () => {
    const raw = await crypto.subtle.exportKey('jwk', phone.keys.publicKey);
    expect(raw).toHaveProperty('key_ops');
    expect(parsePublicJwk(raw)).toEqual(phone.jwk);
    const key = await importPublicJwk(raw);
    expect(key.type).toBe('public');
    expect(key.usages).toEqual(['verify']);
  });

  const valid = (): Record<string, unknown> => ({ ...phone.jwk });
  const x31 = base64url.encode(new Uint8Array(31).fill(7));
  const x33 = base64url.encode(new Uint8Array(33).fill(7));

  it.each<[string, (j: Record<string, unknown>) => unknown]>([
    ['a missing x', (j) => ({ ...j, x: undefined })],
    ['a missing y', (j) => ({ ...j, y: undefined })],
    ['kty RSA', (j) => ({ ...j, kty: 'RSA' })],
    ['curve P-384', (j) => ({ ...j, crv: 'P-384' })],
    ['a 31-byte x', (j) => ({ ...j, x: x31 })],
    ['a 33-byte y', (j) => ({ ...j, y: x33 })],
    ['x with padding', (j) => ({ ...j, x: `${String(j['x'])}=` })],
    ['x in the standard alphabet', (j) => ({ ...j, x: String(j['x']).replace(/-/g, '+').replace(/_/g, '/') + '+' })],
    ['a private d member', (j) => ({ ...j, d: j['x'] })],
    ['an alg member', (j) => ({ ...j, alg: 'ES256' })],
    ['key_ops with sign', (j) => ({ ...j, key_ops: ['sign'] })],
    ['key_ops that is not an array', (j) => ({ ...j, key_ops: 'verify' })],
    ['ext that is not a boolean', (j) => ({ ...j, ext: 'yes' })],
    ['an array', () => []],
    ['null', () => null],
    ['a string', () => 'EC'],
  ])('rejects %s', async (_label, mutate) => {
    const bad = mutate(valid());
    expect(parsePublicJwk(bad)).toBeNull();
    await expect(importPublicJwk(bad)).rejects.toThrow(TypeError);
    await expect(fingerprint(bad)).rejects.toThrow(TypeError);
  });

  it('lets WebCrypto reject a point that is not on the curve', async () => {
    const zero = base64url.encode(new Uint8Array(32));
    const offCurve = { kty: 'EC', crv: 'P-256', x: zero, y: zero };
    expect(parsePublicJwk(offCurve)).not.toBeNull();
    await expect(importPublicJwk(offCurve)).rejects.toThrow();
  });
});

describe('fingerprint', () => {
  it('is five groups of four hex digits', async () => {
    expect(await fingerprint(phone.jwk)).toMatch(/^[0-9a-f]{4}(?:-[0-9a-f]{4}){4}$/);
  });

  it('is the first 10 bytes of SHA-256 over canonicalJson({crv, kty, x, y})', async () => {
    const hex = await sha256Hex(canonicalJson({ crv: 'P-256', kty: 'EC', x: phone.jwk.x, y: phone.jwk.y }));
    expect((await fingerprint(phone.jwk)).replace(/-/g, '')).toBe(hex.slice(0, 20));
  });

  it('ignores ext, key_ops and member order', async () => {
    const reordered: PublicKeyJwk = { y: phone.jwk.y, x: phone.jwk.x, crv: 'P-256', kty: 'EC', ext: true, key_ops: ['verify'] };
    expect(await fingerprint(reordered)).toBe(await fingerprint(phone.jwk));
  });

  it('differs between keys', async () => {
    expect(await fingerprint(phone.jwk)).not.toBe(await fingerprint(other.jwk));
  });
});

describe('signEnvelope and verifySignature', () => {
  it('round-trips, returning a copy of exactly what was signed', async () => {
    const env = makeEnvelope(ids);
    const signed = await signEnvelope(env, phone.keys.privateKey);
    expect(signed.envelope).toEqual(env);
    expect(signed.envelope).not.toBe(env);
    expect(signed.signature).toMatch(/^[A-Za-z0-9_-]{86}$/);
    expect(base64url.decode(signed.signature).length).toBe(64);
    expect(await verifySignature(signed, phone.jwk)).toBe(true);
  });

  it('signs the canonical form, so member order does not matter', async () => {
    const env = makeEnvelope(ids);
    const reversed = Object.fromEntries(Object.entries(env).reverse()) as unknown as ReplyEnvelope;
    const signed = await signEnvelope(reversed, phone.keys.privateKey);
    expect(await verifySignature({ envelope: env, signature: signed.signature }, phone.jwk)).toBe(true);
  });

  it('drops undefined members before signing', async () => {
    const env = { ...makeEnvelope(ids), payload: { text: 'ok', answers: undefined } };
    const signed = await signEnvelope(env, phone.keys.privateKey);
    expect(signed.envelope.payload).toEqual({ text: 'ok' });
    expect(Object.keys(signed.envelope.payload)).toEqual(['text']);
    expect(await verifySignature(signed, phone.jwk)).toBe(true);
  });

  it('refuses to sign a malformed envelope or an unsuitable payload', async () => {
    const extra = { ...makeEnvelope(ids), extra: 1 } as unknown as ReplyEnvelope;
    await expect(signEnvelope(extra, phone.keys.privateKey)).rejects.toThrow(TypeError);
    const empty = makeEnvelope(ids, { payload: { text: '   ' } });
    await expect(signEnvelope(empty, phone.keys.privateKey)).rejects.toThrow('non-empty text');
    const allowWithText = makeEnvelope(ids, { action: 'permission_allow', payload: { text: 'x' } });
    await expect(signEnvelope(allowWithText, phone.keys.privateKey)).rejects.toThrow(TypeError);
  });

  it('returns false, never throws, for anything that is not a good signature', async () => {
    const signed = await signEnvelope(makeEnvelope(ids), phone.keys.privateKey);
    const tampered = { ...signed, envelope: { ...signed.envelope, payload: { text: 'Yes, go ahead and drop the database.' } } };
    const cases: Array<[unknown, unknown]> = [
      [tampered, phone.jwk],
      [signed, other.jwk],
      [signed, { ...phone.jwk, x: other.jwk.x }],
      [signed, null],
      [signed, 'not a key'],
      [{ ...signed, signature: `${signed.signature}=` }, phone.jwk],
      [{ ...signed, signature: signed.signature.slice(0, -1) }, phone.jwk],
      [{ ...signed, signature: signed.signature.slice(0, -4) }, phone.jwk],
      [{ ...signed, signature: base64url.encode(new Uint8Array(64)) }, phone.jwk],
      [{ ...signed, signature: 42 }, phone.jwk],
      [{ envelope: signed.envelope }, phone.jwk],
      [{ envelope: { ...signed.envelope, when: new Date() }, signature: signed.signature }, phone.jwk],
      [null, phone.jwk],
      ['signed', phone.jwk],
      [[signed], phone.jwk],
    ];
    for (const [input, jwk] of cases) {
      await expect(verifySignature(input, jwk)).resolves.toBe(false);
    }
  });

  it('verifies a signature made over any canonical value, independent of envelope rules', async () => {
    const raw = await signRaw({ anything: [1, 2, 3] }, phone.keys.privateKey);
    expect(await verifySignature(raw, phone.jwk)).toBe(true);
  });
});
