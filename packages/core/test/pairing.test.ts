import { describe, expect, it } from 'vitest';
import {
  base64url,
  formatPairingCode,
  generatePairingCode,
  generatePollSecret,
  normalizePairingCode,
  PAIRING_ALPHABET,
  PAIRING_CODE_LENGTH,
} from '../src/index.js';

describe('PAIRING_ALPHABET', () => {
  it('is the contract alphabet: 31 distinct characters with no look-alikes', () => {
    expect(PAIRING_ALPHABET).toBe('ABCDEFGHJKMNPQRSTUVWXYZ23456789');
    expect(new Set(PAIRING_ALPHABET).size).toBe(31);
    for (const c of 'ILO01') expect(PAIRING_ALPHABET).not.toContain(c);
  });
});

describe('generatePairingCode', () => {
  it('makes 8 characters from the alphabet', () => {
    for (let i = 0; i < 500; i++) {
      const code = generatePairingCode();
      expect(code).toHaveLength(PAIRING_CODE_LENGTH);
      for (const c of code) expect(PAIRING_ALPHABET).toContain(c);
      expect(normalizePairingCode(code)).toBe(code);
    }
  });

  it('is practically unique', () => {
    const codes = new Set(Array.from({ length: 2000 }, () => generatePairingCode()));
    expect(codes.size).toBe(2000);
  });

  it('is uniform across the alphabet and across positions (chi-square sanity check)', () => {
    const samples = 31_000;
    const overall = new Map<string, number>();
    const byPosition = Array.from({ length: PAIRING_CODE_LENGTH }, () => new Map<string, number>());
    for (let i = 0; i < samples; i++) {
      const code = generatePairingCode();
      for (let p = 0; p < code.length; p++) {
        const c = code.charAt(p);
        overall.set(c, (overall.get(c) ?? 0) + 1);
        byPosition[p]!.set(c, (byPosition[p]!.get(c) ?? 0) + 1);
      }
    }
    const chiSquare = (counts: Map<string, number>, total: number) => {
      const expected = total / PAIRING_ALPHABET.length;
      let sum = 0;
      for (const c of PAIRING_ALPHABET) sum += ((counts.get(c) ?? 0) - expected) ** 2 / expected;
      return sum;
    };
    // 30 degrees of freedom: the 1-in-a-million critical value is about 78.
    expect(overall.size).toBe(31);
    expect(chiSquare(overall, samples * PAIRING_CODE_LENGTH)).toBeLessThan(80);
    for (const counts of byPosition) expect(chiSquare(counts, samples)).toBeLessThan(80);
  });
});

describe('formatPairingCode', () => {
  it('shows XXXX-XXXX', () => {
    expect(formatPairingCode('ABCDEFGH')).toBe('ABCD-EFGH');
    expect(formatPairingCode('abcd efgh')).toBe('ABCD-EFGH');
  });

  it('round-trips with normalizePairingCode', () => {
    const code = generatePairingCode();
    expect(normalizePairingCode(formatPairingCode(code))).toBe(code);
  });

  it('throws for an invalid code', () => {
    expect(() => formatPairingCode('ABC')).toThrow(TypeError);
    expect(() => formatPairingCode('ABCDEFG0')).toThrow(TypeError);
  });
});

describe('normalizePairingCode', () => {
  it.each([
    ['abcd-efgh', 'ABCDEFGH'],
    ['ABCD-EFGH', 'ABCDEFGH'],
    ['  abcd efgh  ', 'ABCDEFGH'],
    ['AB-CD-EF-GH', 'ABCDEFGH'],
    ['abcd\u2013efgh', 'ABCDEFGH'],
    ['abcd\u2014efgh', 'ABCDEFGH'],
    ['abcd\u00a0efgh', 'ABCDEFGH'],
    ['2345-6789', '23456789'],
  ])('normalizes %j to %s', (input, expected) => {
    expect(normalizePairingCode(input)).toBe(expected);
  });

  it.each([
    ['a letter outside the alphabet (I)', 'ABCD-EFGI'],
    ['O', 'ABCD-EFGO'],
    ['L', 'ABCD-EFGL'],
    ['zero', 'ABCD-EFG0'],
    ['one', 'ABCD-EFG1'],
    ['seven characters', 'ABCD-EFG'],
    ['nine characters', 'ABCD-EFGHJ'],
    ['punctuation', 'ABCD.EFGH'],
    ['empty', ''],
    ['very long input', 'A'.repeat(1000)],
  ])('returns null for %s', (_label, input) => {
    expect(normalizePairingCode(input)).toBeNull();
  });

  it('returns null for non-strings', () => {
    expect(normalizePairingCode(undefined)).toBeNull();
    expect(normalizePairingCode(12345678)).toBeNull();
  });
});

describe('generatePollSecret', () => {
  it('is 32 random bytes as base64url', () => {
    const secret = generatePollSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(base64url.decode(secret).length).toBe(32);
    expect(generatePollSecret()).not.toBe(secret);
  });
});
