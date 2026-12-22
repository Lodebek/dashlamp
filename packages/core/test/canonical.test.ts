import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/index.js';

describe('canonicalJson: values', () => {
  it('writes primitives as JSON does', () => {
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson(false)).toBe('false');
    expect(canonicalJson(0)).toBe('0');
    expect(canonicalJson(-0)).toBe('0');
    expect(canonicalJson(-7)).toBe('-7');
    expect(canonicalJson(Number.MAX_SAFE_INTEGER)).toBe('9007199254740991');
    expect(canonicalJson(Number.MIN_SAFE_INTEGER)).toBe('-9007199254740991');
  });

  it('escapes strings exactly as JSON.stringify does', () => {
    const s = 'quote " backslash \\ newline \n tab \t nul \u0000 line-sep \u2028 emoji \u{1F600} lone \uD800';
    expect(canonicalJson(s)).toBe(JSON.stringify(s));
    expect(canonicalJson({ s })).toBe(`{"s":${JSON.stringify(s)}}`);
  });

  it('keeps arrays in order and writes no whitespace', () => {
    expect(canonicalJson([3, 1, 2, [true, null], 'x'])).toBe('[3,1,2,[true,null],"x"]');
    expect(canonicalJson({ a: [], b: {} })).toBe('{"a":[],"b":{}}');
  });
});

describe('canonicalJson: key order', () => {
  it('sorts keys at every depth, including inside arrays', () => {
    const value = { b: 1, a: { d: [{ z: 1, y: 2 }], c: 2 } };
    expect(canonicalJson(value)).toBe('{"a":{"c":2,"d":[{"y":2,"z":1}]},"b":1}');
  });

  it('sorts integer-like keys as strings, not numerically', () => {
    expect(canonicalJson({ 9: 'nine', 10: 'ten', a: 'a' })).toBe('{"10":"ten","9":"nine","a":"a"}');
  });

  it('sorts by UTF-16 code unit, which differs from code point order for astral characters', () => {
    // U+FF5A (fullwidth z) is code unit 0xFF5A; U+1F600 is the pair 0xD83D 0xDE00, so it sorts first.
    const value = { '\uFF5A': 1, '\u{1F600}': 2, '\u00e9': 3, z: 4, Z: 5, a: 6 };
    expect(canonicalJson(value)).toBe('{"Z":5,"a":6,"z":4,"\u00e9":3,"\u{1F600}":2,"\uFF5A":1}');
  });

  it('gives identical text for the same value built in different key orders', () => {
    const one = { payload: { text: 'hi', answers: { q2: 'b', q1: 'a' } }, v: 1, action: 'reply' };
    const two = { action: 'reply', v: 1, payload: { answers: { q1: 'a', q2: 'b' }, text: 'hi' } };
    const three = Object.assign(Object.create(null) as Record<string, unknown>, { v: 1, action: 'reply', payload: two.payload });
    expect(canonicalJson(one)).toBe(canonicalJson(two));
    expect(canonicalJson(three)).toBe(canonicalJson(two));
  });

  it('is a fixed point through JSON.parse', () => {
    const text = canonicalJson({ z: [1, { y: 'x', b: null }], a: { n: -5, s: '\u00e9' } });
    expect(canonicalJson(JSON.parse(text))).toBe(text);
  });
});

describe('canonicalJson: undefined members', () => {
  it('drops undefined object members at every depth', () => {
    expect(canonicalJson({ a: 1, b: undefined, c: { d: undefined, e: 2 } })).toBe('{"a":1,"c":{"e":2}}');
  });

  it('allows the same object to appear twice when it is not a cycle', () => {
    const shared = { k: 1 };
    expect(canonicalJson({ x: shared, y: [shared, shared] })).toBe('{"x":{"k":1},"y":[{"k":1},{"k":1}]}');
  });
});

describe('canonicalJson: rejections', () => {
  class Point {
    constructor(public x: number) {}
  }
  const cyclicObject: Record<string, unknown> = { a: 1 };
  cyclicObject['self'] = cyclicObject;
  const cyclicArray: unknown[] = [1];
  cyclicArray.push(cyclicArray);
  const symbolKeyed = { a: 1, [Symbol('k')]: 2 };

  it.each<[string, unknown]>([
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['a fraction', 1.5],
    ['2^53', 2 ** 53],
    ['-(2^53)', -(2 ** 53)],
    ['a BigInt', 10n],
    ['a function', () => 1],
    ['a symbol', Symbol('s')],
    ['undefined at the top level', undefined],
    ['undefined inside an array', [1, undefined]],
    ['a sparse array', [1, , 3]],
    ['a cyclic object', cyclicObject],
    ['a cyclic array', cyclicArray],
    ['a Date', new Date(0)],
    ['a Map', new Map([['a', 1]])],
    ['a Set', new Set([1])],
    ['a Uint8Array', new Uint8Array(2)],
    ['a class instance', new Point(1)],
    ['a boxed string', Object('x')],
    ['an object with a symbol key', symbolKeyed],
    ['a nested function member', { a: { f: () => 1 } }],
    ['a nested symbol member', { a: [Symbol('s')] }],
    ['a nested fraction', { a: { b: [0.1] } }],
  ])('throws a TypeError for %s', (_label, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError);
  });

  it('names the offending path in the error', () => {
    expect(() => canonicalJson({ payload: { answers: { q: 1.5 } } })).toThrow('$.payload.answers.q');
  });
});
