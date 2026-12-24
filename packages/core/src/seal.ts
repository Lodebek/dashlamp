/**
 * Sealing text so that only the person's own devices can read it.
 *
 * A PC seals a conversation for the phones and browsers it trusts; the cloud stores and relays the
 * result and cannot read it. Each device holds a second key pair for this, its "reading key"
 * (ECDH P-256, private half non-extractable), next to its signing key. A device vouches for its
 * reading key by signing a statement with the signing key the PC already trusts, so the server
 * cannot slip in a reading key of its own: the PC seals only for reading keys whose statement
 * verifies against a trusted signing key.
 *
 * Construction (WebCrypto only): one random AES-256-GCM content key per sealed text; one ephemeral
 * ECDH key pair per sealed text; for each recipient, ECDH(ephemeral, recipient) -> HKDF-SHA-256 ->
 * an AES-256-GCM key that wraps the content key. The caller's `context` string is authenticated
 * (AES-GCM additional data) on the text and on every wrapped key, so a sealed text cannot be
 * replayed as belonging to another session or position.
 */
import { canonicalJson } from './canonical.js';
import { base64url, randomBytes, utf8 } from './encoding.js';
import { parsePublicJwk } from './keys.js';
import { FILE_CHUNK_BYTES } from './made.js';
import { PRODUCT, type PublicKeyJwk } from './types.js';
import { isPlainObject } from './util.js';

const ECDH_P256: EcKeyGenParams & EcKeyImportParams = { name: 'ECDH', namedCurve: 'P-256' };
const AES_GCM_256: AesKeyGenParams = { name: 'AES-GCM', length: 256 };
const IV_BYTES = 12;
const KEY_BYTES = 32;
/** AES-GCM adds a 16-byte tag. */
const WRAPPED_KEY_BYTES = KEY_BYTES + 16;

export const READING_KEY_PURPOSE = `${PRODUCT.slug}-reading-key-v1`;
const WRAP_INFO = `${PRODUCT.slug}-seal-v1`;
export const SEAL_VERSION = 1;
/** The most devices one text is sealed for. */
export const MAX_SEAL_RECIPIENTS = 16;
/** The longest sealed text accepted, in base64url characters (about 150,000 bytes of text). */
export const MAX_SEALED_CT_CHARS = 200_000;

export interface SealRecipient {
  device_id: string;
  reading_key_jwk: PublicKeyJwk;
}

export interface Sealed {
  v: typeof SEAL_VERSION;
  /** The sealer's one-time public key. */
  epk: PublicKeyJwk;
  iv: string;
  ct: string;
  /** The content key, wrapped once for each device that may read. */
  to: Array<{ device_id: string; iv: string; key: string }>;
}

/** Creates a device's reading key pair. The private half can derive but its bytes can never be read back. */
export async function generateReadingKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ECDH_P256, false, ['deriveBits']);
}

/** Exports the public half of a reading key as exactly `{ kty, crv, x, y }`. */
export async function exportReadingJwk(publicKey: CryptoKey): Promise<PublicKeyJwk> {
  if (publicKey.type !== 'public') throw new TypeError('exportReadingJwk: not a public key');
  const jwk = (await crypto.subtle.exportKey('jwk', publicKey)) as Record<string, unknown>;
  const parsed = parsePublicJwk({ kty: jwk['kty'], crv: jwk['crv'], x: jwk['x'], y: jwk['y'] });
  if (!parsed) throw new TypeError('exportReadingJwk: not a P-256 public key');
  return parsed;
}

export interface ReadingKeyStatement {
  device_id: string;
  reading_key_jwk: PublicKeyJwk;
  issued_at: number;
}

/**
 * The exact text a device signs with its signing key to vouch for its reading key. It names its
 * purpose, so it can never pass as a reply envelope or a notification registration.
 */
export function readingKeyStatementText(s: ReadingKeyStatement): string {
  return canonicalJson({
    purpose: READING_KEY_PURPOSE,
    device_id: s.device_id,
    reading_key_jwk: { crv: s.reading_key_jwk.crv, kty: s.reading_key_jwk.kty, x: s.reading_key_jwk.x, y: s.reading_key_jwk.y },
    issued_at: s.issued_at,
  });
}

async function wrapKeyFor(privateKey: CryptoKey, publicKey: CryptoKey, deviceId: string, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: utf8(`${WRAP_INFO}|${deviceId}`) },
    material,
    AES_GCM_256,
    false,
    [usage],
  );
}

/** The longest sealed chunk of a file, in base64url characters (FILE_CHUNK_BYTES plus the tag). */
export const MAX_SEALED_CHUNK_CT_CHARS = Math.ceil(((FILE_CHUNK_BYTES + 16) * 4) / 3);

/**
 * Seals `plaintext` for the given devices. `context` says what the text is (which session, which
 * position); the same string must be given to openSealed. Throws a TypeError for no recipients,
 * too many, a repeated device or an invalid key.
 */
export async function sealFor(recipients: readonly SealRecipient[], plaintext: string, context: string): Promise<Sealed> {
  return sealBytesFor(recipients, utf8(plaintext), context);
}

/** The same for raw bytes (one chunk of a file); open with openSealedBytes. */
export async function sealBytesFor(recipients: readonly SealRecipient[], plaintext: Uint8Array, context: string): Promise<Sealed> {
  if (!recipients.length) throw new TypeError('sealFor: nobody to seal for');
  if (recipients.length > MAX_SEAL_RECIPIENTS) throw new TypeError('sealFor: too many recipients');
  if (new Set(recipients.map((r) => r.device_id)).size !== recipients.length) throw new TypeError('sealFor: a device is listed twice');
  const aad = utf8(context);
  const contentBytes = randomBytes(KEY_BYTES);
  const contentKey = await crypto.subtle.importKey('raw', contentBytes, AES_GCM_256, false, ['encrypt']);
  const iv = randomBytes(IV_BYTES);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, contentKey, plaintext as Uint8Array<ArrayBuffer>));
  const eph = await crypto.subtle.generateKey(ECDH_P256, false, ['deriveBits']);
  const to: Sealed['to'] = [];
  for (const r of recipients) {
    const jwk = parsePublicJwk(r.reading_key_jwk);
    if (!jwk) throw new TypeError('sealFor: not a valid P-256 public key');
    const pub = await crypto.subtle.importKey('jwk', { ...jwk, ext: true }, ECDH_P256, true, []);
    const wrapKey = await wrapKeyFor(eph.privateKey, pub, r.device_id, 'encrypt');
    const wiv = randomBytes(IV_BYTES);
    const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: wiv, additionalData: aad }, wrapKey, contentBytes));
    to.push({ device_id: r.device_id, iv: base64url.encode(wiv), key: base64url.encode(wrapped) });
  }
  contentBytes.fill(0);
  return { v: SEAL_VERSION, epk: await exportReadingJwk(eph.publicKey), iv: base64url.encode(iv), ct: base64url.encode(ct), to };
}

function bytesOf(x: unknown, length: number | null): Uint8Array<ArrayBuffer> | null {
  if (typeof x !== 'string') return null;
  try {
    const b = base64url.decode(x);
    return length === null || b.length === length ? b : null;
  } catch {
    return null;
  }
}

/** True when `x` has exactly the shape of a sealed text, within the size limits. Does not decrypt. */
export function validateSealedShape(x: unknown): x is Sealed {
  return sealedShape(x, MAX_SEALED_CT_CHARS);
}

/** The same for a sealed chunk of a file, which may be longer than a sealed text. */
export function validateSealedChunkShape(x: unknown): x is Sealed {
  return sealedShape(x, MAX_SEALED_CHUNK_CT_CHARS);
}

function sealedShape(x: unknown, maxCt: number): x is Sealed {
  if (!isPlainObject(x)) return false;
  if (Object.keys(x).sort().join() !== 'ct,epk,iv,to,v') return false;
  if (x['v'] !== SEAL_VERSION || !parsePublicJwk(x['epk'])) return false;
  if (!bytesOf(x['iv'], IV_BYTES)) return false;
  const ct = x['ct'];
  if (typeof ct !== 'string' || ct.length > maxCt || !bytesOf(ct, null)) return false;
  const to = x['to'];
  if (!Array.isArray(to) || !to.length || to.length > MAX_SEAL_RECIPIENTS) return false;
  const seen = new Set<string>();
  for (const t of to) {
    if (!isPlainObject(t) || Object.keys(t).sort().join() !== 'device_id,iv,key') return false;
    const id = t['device_id'];
    if (typeof id !== 'string' || !id || id.length > 64 || seen.has(id)) return false;
    seen.add(id);
    if (!bytesOf(t['iv'], IV_BYTES) || !bytesOf(t['key'], WRAPPED_KEY_BYTES)) return false;
  }
  return true;
}

/**
 * Opens a sealed text with this device's reading key. Throws an Error when the shape is wrong,
 * the text was not sealed for this device, the context differs, or anything was altered.
 */
export async function openSealed(sealed: unknown, deviceId: string, privateKey: CryptoKey, context: string): Promise<string> {
  if (!validateSealedShape(sealed)) throw new Error('openSealed: not a sealed text');
  const plain = await openBytes(sealed, deviceId, privateKey, context);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    throw new Error('openSealed: could not open it (wrong device, wrong context, or altered)');
  }
}

/** Opens a sealed chunk of a file. Throws as openSealed does. */
export async function openSealedBytes(sealed: unknown, deviceId: string, privateKey: CryptoKey, context: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!validateSealedChunkShape(sealed)) throw new Error('openSealed: not a sealed chunk');
  return new Uint8Array(await openBytes(sealed, deviceId, privateKey, context));
}

async function openBytes(sealed: Sealed, deviceId: string, privateKey: CryptoKey, context: string): Promise<ArrayBuffer> {
  const mine = sealed.to.find((t) => t.device_id === deviceId);
  if (!mine) throw new Error('openSealed: not sealed for this device');
  const aad = utf8(context);
  try {
    const epk = await crypto.subtle.importKey('jwk', { ...sealed.epk, ext: true }, ECDH_P256, true, []);
    const wrapKey = await wrapKeyFor(privateKey, epk, deviceId, 'decrypt');
    const contentBytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64url.decode(mine.iv), additionalData: aad }, wrapKey, base64url.decode(mine.key));
    const contentKey = await crypto.subtle.importKey('raw', contentBytes, AES_GCM_256, false, ['decrypt']);
    return await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64url.decode(sealed.iv), additionalData: aad }, contentKey, base64url.decode(sealed.ct));
  } catch {
    throw new Error('openSealed: could not open it (wrong device, wrong context, or altered)');
  }
}
