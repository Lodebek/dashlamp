import { describe, expect, it } from 'vitest';
import { base64url, isUuid, randomBytes, sha256Hex, toHex, utf8, uuid } from '../src/index.js';

/** Reference encoder built on btoa, independent of ours. */
function referenceBase64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

describe('utf8', () => {
  it('encodes ASCII, multi-byte and astral characters', () => {
    expect([...utf8('A')]).toEqual([0x41]);
    expect([...utf8('\u00e9')]).toEqual([0xc3, 0xa9]);
    expect([...utf8('\u20ac')]).toEqual([0xe2, 0x82, 0xac]);
    expect([...utf8('\u{1F600}')]).toEqual([0xf0, 0x9f, 0x98, 0x80]);
  });

  it('turns a lone surrogate into U+FFFD, as TextEncoder specifies', () => {
    expect([...utf8('\uD800')]).toEqual([0xef, 0xbf, 0xbd]);
  });
});

describe('base64url', () => {
  const enc = (s: string) => base64url.encode(utf8(s));

  it('matches the RFC 4648 test vectors, without padding', () => {
    expect(enc('')).toBe('');
    expect(enc('f')).toBe('Zg');
    expect(enc('fo')).toBe('Zm8');
    expect(enc('foo')).toBe('Zm9v');
    expect(enc('foob')).toBe('Zm9vYg');
    expect(enc('fooba')).toBe('Zm9vYmE');
    expect(enc('foobar')).toBe('Zm9vYmFy');
  });

  it('uses the URL-safe alphabet', () => {
    expect(base64url.encode(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe('-_-_');
  });

  it('round-trips every length from 0 to 100 and agrees with a btoa-based reference', () => {
    for (let n = 0; n <= 100; n++) {
      const bytes = randomBytes(n);
      const text = base64url.encode(bytes);
      expect(text).toBe(referenceBase64url(bytes));
      expect([...base64url.decode(text)]).toEqual([...bytes]);
    }
  });

  it.each([
    ['padding', 'Zg=='],
    ['single padding', 'Zm8='],
    ['inner space', 'Zm 9v'],
    ['trailing newline', 'Zm9v\n'],
    ['leading space', ' Zm9v'],
    ['standard-alphabet plus', 'Zm+v'],
    ['standard-alphabet slash', 'Zm/v'],
    ['non-ASCII', 'Zm9\u00e9'],
    ['impossible length', 'Zm9vY'],
    ['one character', 'Z'],
    ['non-canonical trailing bits (2 chars)', 'Zh'],
    ['non-canonical trailing bits (3 chars)', 'Zm9'],
  ])('rejects %s', (_label, input) => {
    expect(() => base64url.decode(input)).toThrow(TypeError);
  });

  it('rejects a non-string', () => {
    expect(() => base64url.decode(42 as unknown as string)).toThrow(TypeError);
  });

  it('is frozen', () => {
    expect(Object.isFrozen(base64url)).toBe(true);
  });
});

describe('toHex and sha256Hex', () => {
  it('formats bytes as two lowercase hex digits each', () => {
    expect(toHex(new Uint8Array([0, 1, 15, 16, 171, 255]))).toBe('00010f10abff');
  });

  it('matches the FIPS 180-2 SHA-256 vectors', async () => {
    expect(await sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('hashes a string as its UTF-8 bytes', async () => {
    expect(await sha256Hex('h\u00e9llo')).toBe(await sha256Hex(utf8('h\u00e9llo')));
  });

  it('accepts a view into a larger buffer and hashes only the view', async () => {
    const big = utf8('xxabcxx');
    expect(await sha256Hex(big.subarray(2, 5))).toBe(await sha256Hex('abc'));
  });
});

describe('randomBytes', () => {
  it('returns the requested length, including more than one getRandomValues call can fill', () => {
    expect(randomBytes(0).length).toBe(0);
    expect(randomBytes(1).length).toBe(1);
    const big = randomBytes(70_000);
    expect(big.length).toBe(70_000);
    // The tail beyond the first 65536-byte chunk is filled too.
    expect(big.subarray(65_536).some((b) => b !== 0)).toBe(true);
  });

  it('throws for a negative or fractional length', () => {
    expect(() => randomBytes(-1)).toThrow(RangeError);
    expect(() => randomBytes(1.5)).toThrow(RangeError);
  });
});

describe('uuid and isUuid', () => {
  it('produces distinct canonical version-4 UUIDs', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const id = uuid();
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(isUuid(id)).toBe(true);
      seen.add(id);
    }
    expect(seen.size).toBe(1000);
  });

  it.each([
    ['uppercase', 'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11'],
    ['braces', '{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}'],
    ['no dashes', 'a0eebc999c0b4ef8bb6d6bb9bd380a11'],
    ['too short', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1'],
    ['non-hex', 'g0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'],
    ['trailing newline', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11\n'],
  ])('isUuid rejects %s', (_label, input) => {
    expect(isUuid(input)).toBe(false);
  });

  it('isUuid rejects non-strings', () => {
    expect(isUuid(undefined)).toBe(false);
    expect(isUuid(null)).toBe(false);
    expect(isUuid(123)).toBe(false);
  });
});
