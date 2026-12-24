/**
 * This browser's signing key: the only place in the web app that touches key material.
 *
 * The key pair is ECDSA P-256, generated with `extractable: false` and kept in IndexedDB as
 * CryptoKey objects. The private key's bytes can never be read back by this page, by an
 * extension reading storage, or by the server; all this code can do with it is sign.
 */
import { signFileDrop, signStart, signEnd, signShowCode, type EndEnvelope, type ShowCodeEnvelope, type SignedEnd, type SignedShowCode, type FileDrop, type SignedFileDrop, type SignedStart, type StartEnvelope } from '@/lib/core';
import type { PcPin } from '@/lib/pc-trust';
import {
  exportPublicJwk,
  exportReadingJwk,
  generateReadingKeyPair,
  openSealed,
  openSealedBytes,
  readingKeyStatementText,
  fingerprint as fingerprintOf,
  generateSigningKeyPair,
  signCanonical,
  signEnvelope as coreSign,
  type PublicKeyJwk,
  type ReplyEnvelope,
  type SignedReply,
} from './core';

export interface DeviceKeyInfo {
  public_key_jwk: PublicKeyJwk;
  /** Five groups of four hex digits. */
  fingerprint: string;
}

const DB_NAME = 'dashlamp-device';
const STORE = 'keys';
const KEY_ID = 'signing-key-v1';
const READING_ID = 'reading-key-v1';
/** One per computer: whether its person said its code matched, and the keys they said it about. */
const PIN_PREFIX = 'pc-pin-v1:';

interface StoredKey {
  pair: CryptoKeyPair;
  public_key_jwk: PublicKeyJwk;
  fingerprint: string;
  created_at: number;
}

/** This device's reading key (ECDH, non-extractable): opens conversations sealed for it. */
interface StoredReadingKey {
  pair: CryptoKeyPair;
  public_key_jwk: PublicKeyJwk;
  /** The device id this key was registered for with the server, or null while it is not. */
  registered_for: string | null;
  created_at: number;
}

/** True when this browser can hold a non-extractable signing key (needs HTTPS or localhost). */
export function canSignHere(): boolean {
  return typeof window !== 'undefined' && !!window.crypto?.subtle && typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open key storage.'));
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      let value: T;
      req.onsuccess = () => {
        value = req.result;
      };
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error ?? new Error('Key storage failed.'));
      tx.onabort = () => reject(tx.error ?? new Error('Key storage was interrupted.'));
    });
  } finally {
    db.close();
  }
}

/** A key object the browser can actually sign with. Some browsers have handed back null for a stored key. */
function usable(key: unknown): key is CryptoKey {
  return typeof CryptoKey !== 'undefined' && key instanceof CryptoKey && key.type === 'private' && key.usages.includes('sign');
}

/**
 * The stored key, or null when there is none or when what came back from storage cannot sign.
 * A phone's browser can lose or damage what a page stored (Safari clears a tab's storage after
 * a week without a visit). Treating that as "no key" sends the person to pair again, which is the
 * fix, instead of letting a reply fail when they press send.
 */
async function readStored(): Promise<StoredKey | null> {
  if (!canSignHere()) return null;
  const found = await withStore<StoredKey | undefined>('readonly', (s) => s.get(KEY_ID) as IDBRequest<StoredKey | undefined>);
  if (!found) return null;
  return usable(found.pair?.privateKey) ? found : null;
}

/** Asks the browser not to clear this site's storage under pressure. Best effort; never blocks or throws. */
function askToKeepStorage(): void {
  try {
    void navigator.storage?.persist?.().catch(() => false);
  } catch {
    /* not available here */
  }
}

/**
 * Makes this browser's signing key and stores it. If a key already exists it is replaced, so
 * call this only when registering the device (the old key's replies stop verifying on the PC
 * once the old device is revoked there).
 */
export async function createDeviceKey(): Promise<DeviceKeyInfo> {
  if (!canSignHere()) throw new Error('This browser cannot hold a signing key. Open the app over HTTPS.');
  const pair = await generateSigningKeyPair();
  if (pair.privateKey.extractable) throw new Error('The browser made an extractable key; refusing to use it.');
  const public_key_jwk = await exportPublicJwk(pair.publicKey);
  const fingerprint = await fingerprintOf(public_key_jwk);
  const stored: StoredKey = { pair, public_key_jwk, fingerprint, created_at: Math.floor(Date.now() / 1000) };
  await withStore('readwrite', (s) => s.put(stored, KEY_ID));
  // A reading key was vouched for by the old signing key: it has to be registered again for this device.
  await withStore('readwrite', (s) => s.delete(READING_ID));
  // Read it back: a browser that cannot keep the key should say so now, while the person is
  // pairing, not later when a reply fails.
  const kept = await readStored();
  if (!kept || kept.fingerprint !== fingerprint) {
    throw new Error('This browser could not keep the signing key. Private windows and some in-app browsers cannot; open the app in the normal browser.');
  }
  askToKeepStorage();
  return { public_key_jwk, fingerprint };
}

/** The key this browser already holds, or null. */
export async function loadDeviceKey(): Promise<DeviceKeyInfo | null> {
  const stored = await readStored();
  return stored ? { public_key_jwk: stored.public_key_jwk, fingerprint: stored.fingerprint } : null;
}

/** Removes this browser's key (after the device is revoked, or to start over). */
export async function forgetDeviceKey(): Promise<void> {
  if (!canSignHere()) return;
  await withStore('readwrite', (s) => s.delete(KEY_ID));
  await withStore('readwrite', (s) => s.delete(READING_ID));
  // Answers about computers belong to this registration: a device paired again is asked again.
  await withStore('readwrite', (s) => s.delete(IDBKeyRange.bound(PIN_PREFIX, `${PIN_PREFIX}\uffff`)));
}

/** What this device remembers about a computer's keys (public keys only), or null. */
export async function readPcPin(pcDeviceId: string): Promise<PcPin | null> {
  if (!canSignHere()) return null;
  return (await withStore<PcPin | undefined>('readonly', (s) => s.get(PIN_PREFIX + pcDeviceId) as IDBRequest<PcPin | undefined>)) ?? null;
}

export async function writePcPin(pcDeviceId: string, pin: PcPin | null): Promise<void> {
  if (pin) await withStore('readwrite', (s) => s.put(pin, PIN_PREFIX + pcDeviceId));
  else await withStore('readwrite', (s) => s.delete(PIN_PREFIX + pcDeviceId));
}

/** Signs the message that names added files. It has its own purpose, so it can never pass as a reply or a start. */
export async function signFileDropHere(drop: FileDrop): Promise<SignedFileDrop> {
  const stored = await readStored();
  if (!stored) throw new Error('This device has no signing key yet. Pair it first.');
  return signFileDrop(drop, stored.pair.privateKey);
}

/** A reading key the browser can derive with, or null (same caution as for the signing key). */
async function readReading(): Promise<StoredReadingKey | null> {
  if (!canSignHere()) return null;
  const found = await withStore<StoredReadingKey | undefined>('readonly', (s) => s.get(READING_ID) as IDBRequest<StoredReadingKey | undefined>);
  const k = found?.pair?.privateKey;
  return found && typeof CryptoKey !== 'undefined' && k instanceof CryptoKey && k.type === 'private' && k.usages.includes('deriveBits') ? found : null;
}

/** What the server is sent to register a reading key: the body of PUT /me/devices/:id/reading-key. */
export interface ReadingKeyRegistration {
  reading_key_jwk: PublicKeyJwk;
  issued_at: number;
  signature: string;
}

let ensuring: Promise<boolean> | null = null;

/**
 * Makes sure this device has a reading key and that the server holds it for `deviceId`. A new key
 * is signed with this browser's signing key, so the PC can tell it is this device's own. `send`
 * delivers the registration (src/data/api.ts). Safe to call often; returns false, never throws,
 * when there is no signing key or anything fails.
 */
export function ensureReadingKey(deviceId: string, send: (body: ReadingKeyRegistration) => Promise<void>): Promise<boolean> {
  ensuring ??= (async () => {
    try {
      if (!(await readStored())) return false;
      let stored = await readReading();
      if (stored?.registered_for === deviceId) return true;
      if (!stored) {
        const pair = await generateReadingKeyPair();
        if (pair.privateKey.extractable) return false;
        stored = { pair, public_key_jwk: await exportReadingJwk(pair.publicKey), registered_for: null, created_at: Math.floor(Date.now() / 1000) };
        await withStore('readwrite', (s) => s.put(stored, READING_ID));
      }
      const issued_at = Math.floor(Date.now() / 1000);
      const signature = await signStatement(readingKeyStatementText({ device_id: deviceId, reading_key_jwk: stored.public_key_jwk, issued_at }));
      await send({ reading_key_jwk: stored.public_key_jwk, issued_at, signature });
      await withStore('readwrite', (s) => s.put({ ...stored, registered_for: deviceId }, READING_ID));
      return true;
    } catch {
      return false;
    }
  })().finally(() => {
    ensuring = null;
  });
  return ensuring;
}

/** Opens a sealed conversation page with this device's reading key. Throws when there is no key or it will not open. */
export async function openConversationSealed(sealed: unknown, deviceId: string, context: string): Promise<string> {
  const stored = await readReading();
  if (!stored) throw new Error('This device has no reading key yet.');
  return openSealed(sealed, deviceId, stored.pair.privateKey, context);
}

/** The same for one sealed chunk of a made file, as raw bytes. */
export async function openConversationSealedBytes(sealed: unknown, deviceId: string, context: string): Promise<Uint8Array> {
  const stored = await readReading();
  if (!stored) throw new Error('This device has no reading key yet.');
  return openSealedBytes(sealed, deviceId, stored.pair.privateKey, context);
}

/** Signs the exact canonical bytes of the envelope with this browser's key. */
export async function signEnvelope(envelope: ReplyEnvelope): Promise<SignedReply> {
  const stored = await readStored();
  if (!stored) throw new Error('This device has no signing key yet. Pair it first.');
  return coreSign(envelope, stored.pair.privateKey);
}

/** Signs a request to start a session. It names its own purpose, so it can never pass as a reply. */
export async function signStartHere(start: StartEnvelope): Promise<SignedStart> {
  const stored = await readStored();
  if (!stored) throw new Error('This device has no signing key yet. Pair it first.');
  return signStart(start, stored.pair.privateKey);
}

export async function signEndHere(end: EndEnvelope): Promise<SignedEnd> {
  const stored = await readStored();
  if (!stored) throw new Error('This device has no signing key yet. Pair it first.');
  return signEnd(end, stored.pair.privateKey);
}

export async function signShowCodeHere(showCode: ShowCodeEnvelope): Promise<SignedShowCode> {
  const stored = await readStored();
  if (!stored) throw new Error('This device has no signing key yet. Pair it first.');
  return signShowCode(showCode, stored.pair.privateKey);
}

/**
 * Signs a canonical statement (core's canonical JSON, such as notifyRegistrationText) with this
 * browser's key. Returns the base64url signature.
 */
export async function signStatement(canonical: string): Promise<string> {
  const stored = await readStored();
  if (!stored) throw new Error('This device has no signing key yet. Pair it first.');
  return signCanonical(canonical, stored.pair.privateKey);
}

/** RFC 4122 v4 UUID; works on plain-HTTP LAN addresses where crypto.randomUUID is missing. */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
