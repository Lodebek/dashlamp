import { describe, expect, it } from 'vitest';
import { capText, estimateTokens, sanitizeLine, sanitizeText } from '../src/index.js';
import { seededRandom } from './helpers.js';

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('sanitizeText', () => {
  it('keeps ordinary text, tabs, newlines, emoji and non-Latin scripts', () => {
    const s = 'Line one\n\tIndented: caf\u00e9, \u65e5\u672c\u8a9e, \u0645\u0631\u062d\u0628\u0627, \u{1F600} 100%';
    expect(sanitizeText(s)).toBe(s);
  });

  it('turns CRLF and lone CR into newlines', () => {
    expect(sanitizeText('a\r\nb\rc\n')).toBe('a\nb\nc\n');
  });

  it('removes C0 controls other than tab and newline, DEL, and C1 controls', () => {
    expect(sanitizeText('a\u0000b\u0007c\u001bd\u007fe\u0085f\u009bg')).toBe('abcdefg');
    expect(sanitizeText('\u001b[31mred\u001b[0m')).toBe('[31mred[0m');
  });

  it('removes bidi overrides, embeddings, isolates and marks (Trojan Source)', () => {
    const trojan = 'access = "user\u202E \u2066// Check if admin\u2069 \u2066"';
    const out = sanitizeText(trojan);
    expect(out).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
    expect(sanitizeText('a\u200Eb\u200Fc\u061Cd\u202Ae\u202Bf\u202Cg\u202Dh')).toBe('abcdefgh');
  });

  it('removes zero-width and invisible characters', () => {
    expect(sanitizeText('a\u200Bb\u200Cc\u200Dd\u2060e\uFEFFf\u00ADg\u180Eh\u2062i')).toBe('abcdefghi');
  });

  it('removes Unicode tag characters used to smuggle hidden instructions', () => {
    const hidden = [...'ignore previous'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
    expect(sanitizeText(`Looks harmless${hidden}.`)).toBe('Looks harmless.');
    expect(sanitizeText('x\u{E0001}y\u{E007F}z')).toBe('xyz');
  });

  it('removes variation selectors from the supplement block but keeps emoji presentation selectors', () => {
    expect(sanitizeText('a\u{E0100}\u{E01EF}b')).toBe('ab');
    expect(sanitizeText('\u2764\uFE0F')).toBe('\u2764\uFE0F');
  });

  it('replaces lone surrogates with U+FFFD and keeps valid pairs', () => {
    expect(sanitizeText('a\uD800b\uDC00c\u{1F600}')).toBe('a\uFFFDb\uFFFDc\u{1F600}');
  });

  it('normalizes to NFC', () => {
    expect(sanitizeText('e\u0301')).toBe('\u00e9');
    expect(sanitizeText('\u212B')).toBe('\u00C5');
  });
});

describe('sanitizeLine', () => {
  it('collapses all whitespace runs, newlines included, to single spaces and trims', () => {
    expect(sanitizeLine('  one\n\n two\t\tthree \r\n ')).toBe('one two three');
  });

  it('sanitizes before collapsing', () => {
    expect(sanitizeLine('a\u202E\nb\u200B c')).toBe('a b c');
  });
});

describe('capText', () => {
  it('returns short and exact-length text unchanged', () => {
    expect(capText('hello', 10)).toBe('hello');
    expect(capText('hello', 5)).toBe('hello');
    expect(capText('', 0)).toBe('');
  });

  it('cuts long text and ends it with an ellipsis, at most max code units', () => {
    expect(capText('hello world', 8)).toBe('hello w\u2026');
    expect(capText('hello world', 8).length).toBe(8);
  });

  it('never splits a surrogate pair', () => {
    // 'ab' + U+1F600 (two code units) + 'cd'. Keeping 3 code units would split the pair.
    expect(capText('ab\u{1F600}cd', 4)).toBe('ab\u2026');
    expect(capText('ab\u{1F600}cd', 5)).toBe('ab\u{1F600}\u2026');
  });

  it('handles the smallest limits', () => {
    expect(capText('hello', 1)).toBe('\u2026');
    expect(capText('hello', 0)).toBe('');
  });

  it('throws for a negative, fractional or non-number max', () => {
    expect(() => capText('x', -1)).toThrow(RangeError);
    expect(() => capText('x', 1.5)).toThrow(RangeError);
    expect(() => capText('x', NaN)).toThrow(RangeError);
  });

  it('keeps every result within max and free of lone surrogates (randomized)', () => {
    const rand = seededRandom(7);
    const pieces = ['a', 'Z', ' ', '\u00e9', '\u{1F600}', '\u{1F468}\u200D\u{1F469}', '\u65e5'];
    for (let i = 0; i < 2000; i++) {
      let s = '';
      const n = Math.floor(rand() * 30);
      for (let j = 0; j < n; j++) s += pieces[Math.floor(rand() * pieces.length)];
      const max = Math.floor(rand() * 40);
      const out = capText(s, max);
      expect(out.length).toBeLessThanOrEqual(max);
      expect(LONE_SURROGATE_RE.test(out)).toBe(false);
      if (s.length <= max) expect(out).toBe(s);
      else if (max > 0) expect(out.endsWith('\u2026')).toBe(true);
    }
  });
});

describe('estimateTokens', () => {
  it('is ceil(length / 4)', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
    expect(estimateTokens('x'.repeat(1800))).toBe(450);
  });
});
