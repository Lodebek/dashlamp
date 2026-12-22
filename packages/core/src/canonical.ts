/**
 * Canonical JSON: the exact text whose UTF-8 bytes are signed. It is a strict subset of
 * RFC 8785 (JCS) for the values it accepts: object keys sorted by UTF-16 code unit at every
 * depth, no whitespace, arrays in order, strings escaped as JSON.stringify does, and numbers
 * limited to safe integers so their text form is unambiguous on every platform.
 */

/**
 * Serializes `value` canonically. Object members whose value is undefined are dropped.
 * Throws a TypeError for anything that has no single canonical form: non-finite numbers,
 * fractions, integers beyond Number.MAX_SAFE_INTEGER, BigInt, functions, symbols (as values
 * or keys), undefined at the top level or inside arrays, sparse arrays, cycles, and objects
 * that are not plain (Date, Map, Set, typed arrays, class instances, boxed primitives).
 * Shared references that are not cycles are fine.
 */
export function canonicalJson(value: unknown): string {
  return write(value, new Set<object>(), '$');
}

function fail(path: string, why: string): never {
  throw new TypeError(`canonicalJson: ${path} ${why}`);
}

function write(value: unknown, ancestors: Set<object>, path: string): string {
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(value)) fail(path, 'is not a safe integer');
      return String(value); // String(-0) is "0", as JSON.stringify gives.
    case 'object':
      break;
    default:
      return fail(path, `has unsupported type ${typeof value}`);
  }
  if (value === null) return 'null';
  if (ancestors.has(value)) fail(path, 'is a cycle');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) fail(path, 'is not a plain array');
      const parts: string[] = [];
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) fail(`${path}[${i}]`, 'is a hole in a sparse array');
        parts.push(write(value[i], ancestors, `${path}[${i}]`));
      }
      return `[${parts.join(',')}]`;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) fail(path, 'is not a plain object');
    if (Object.getOwnPropertySymbols(value).length > 0) fail(path, 'has symbol keys');
    const record = value as Record<string, unknown>;
    // Array.prototype.sort with no comparator orders strings by UTF-16 code unit.
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const member = record[key];
      if (member === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${write(member, ancestors, `${path}.${key}`)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}
