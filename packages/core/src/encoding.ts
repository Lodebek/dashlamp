/**
 * Byte and text encodings. Standard globals only (TextEncoder, WebCrypto), so the same code
 * runs in browsers, including Safari on iOS, and in Node 22+.
 */

const encoder = new TextEncoder();

/** UTF-8 bytes of `str`. Lone surrogates become U+FFFD, exactly as TextEncoder specifies. */
export function utf8(str: string): Uint8Array<ArrayBuffer> {
  return encoder.encode(str);
}

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64URL_LOOKUP: Int8Array = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < 64; i++) table[B64URL_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

function b64Char(sextet: number): string {
  return B64URL_ALPHABET.charAt(sextet & 63);
}

function b64Value(str: string, index: number): number {
  const code = str.charCodeAt(index);
  const value = code < 128 ? (B64URL_LOOKUP[code] ?? -1) : -1;
  if (value < 0) throw new TypeError(`base64url: invalid character at position ${index}`);
  return value;
}

/** Encodes bytes as base64url without padding (RFC 4648 section 5). */
function encodeBase64url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += b64Char(n >>> 18) + b64Char(n >>> 12) + b64Char(n >>> 6) + b64Char(n);
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += b64Char(n >>> 18) + b64Char(n >>> 12);
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += b64Char(n >>> 18) + b64Char(n >>> 12) + b64Char(n >>> 6);
  }
  return out;
}

/**
 * Decodes unpadded base64url. Strict: throws a TypeError on padding, whitespace, characters
 * outside the URL-safe alphabet, impossible lengths, and non-zero trailing bits, so every byte
 * string has exactly one accepted encoding.
 */
function decodeBase64url(str: string): Uint8Array<ArrayBuffer> {
  if (typeof str !== 'string') throw new TypeError('base64url: expected a string');
  const len = str.length;
  if (len % 4 === 1) throw new TypeError('base64url: invalid length');
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let o = 0;
  let i = 0;
  for (; i + 4 <= len; i += 4) {
    const n =
      (b64Value(str, i) << 18) | (b64Value(str, i + 1) << 12) | (b64Value(str, i + 2) << 6) | b64Value(str, i + 3);
    out[o++] = (n >>> 16) & 255;
    out[o++] = (n >>> 8) & 255;
    out[o++] = n & 255;
  }
  const rest = len - i;
  if (rest === 2) {
    const a = b64Value(str, i);
    const b = b64Value(str, i + 1);
    if ((b & 15) !== 0) throw new TypeError('base64url: non-canonical trailing bits');
    out[o++] = (a << 2) | (b >>> 4);
  } else if (rest === 3) {
    const a = b64Value(str, i);
    const b = b64Value(str, i + 1);
    const c = b64Value(str, i + 2);
    if ((c & 3) !== 0) throw new TypeError('base64url: non-canonical trailing bits');
    out[o++] = (a << 2) | (b >>> 4);
    out[o++] = ((b & 15) << 4) | (c >>> 2);
  }
  return out;
}

/** Unpadded, strict base64url (RFC 4648 section 5). `decode` throws a TypeError on any non-canonical input. */
export const base64url: {
  readonly encode: (bytes: Uint8Array) => string;
  readonly decode: (str: string) => Uint8Array<ArrayBuffer>;
} = Object.freeze({ encode: encodeBase64url, decode: decodeBase64url });

/** Lowercase hexadecimal, two digits per byte. */
export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += (b < 16 ? '0' : '') + b.toString(16);
  return out;
}

/** SHA-256 of the UTF-8 bytes of a string, or of raw bytes, as 64 lowercase hex digits. */
export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? utf8(input) : new Uint8Array(input);
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
}

const MAX_GET_RANDOM_VALUES_BYTES = 65536;

/** `n` bytes from the platform's cryptographically secure generator. Throws a RangeError unless n is a non-negative integer. */
export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('randomBytes: n must be a non-negative integer');
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += MAX_GET_RANDOM_VALUES_BYTES) {
    crypto.getRandomValues(out.subarray(i, Math.min(n, i + MAX_GET_RANDOM_VALUES_BYTES)));
  }
  return out;
}

/** A random (version 4) UUID in canonical lowercase form. Works in insecure contexts too, unlike crypto.randomUUID. */
export function uuid(): string {
  const b = randomBytes(16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = toHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * True for a UUID in canonical lowercase 8-4-4-4-12 form. Uppercase is refused on purpose, so an
 * id has exactly one spelling and string comparisons (replay cache, wait lookup) cannot be dodged.
 */
export function isUuid(x: unknown): x is string {
  return typeof x === 'string' && UUID_RE.test(x);
}
