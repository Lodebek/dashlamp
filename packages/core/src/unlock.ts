/**
 * Fingerprint or face unlock (and Windows Hello): what a device's passkey signs, and how those
 * answers are checked. WebCrypto only, so the server and the PC program use the very same code.
 *
 * A passkey never replaces the device's signing key. The signing key still signs replies, starts,
 * ends and file drops; the passkey adds proof that the person was there:
 *   - a lock statement, signed by the device's signing key, tells the PC which passkey is this device's;
 *   - an unlock proof is the passkey's answer to a challenge that includes the time of the unlock;
 *   - a check is one more answer, to a challenge that includes the digest of one exact action.
 */
import { canonicalJson } from './canonical.js';
import { base64url, isUuid, utf8 } from './encoding.js';
import { verifyCanonical } from './signing.js';
import { MAX_CLOCK_SKEW_SECONDS, PRODUCT, type PublicKeyJwk, type UnixSeconds, type Uuid } from './types.js';
import { isNonNegativeInt, isPlainObject } from './util.js';

export const LOCK_PURPOSE = `${PRODUCT.slug}-lock-v1`;
export const LOCK_OFF_PURPOSE = `${PRODUCT.slug}-lock-off-v1`;
export const LOCK_ENROLL_PURPOSE = `${PRODUCT.slug}-lock-enroll-v1`;
export const UNLOCK_PURPOSE = `${PRODUCT.slug}-unlock-v1`;
export const RISKY_ALLOW_PURPOSE = `${PRODUCT.slug}-risky-allow-v1`;
export const ACTION_CHECK_PURPOSE = `${PRODUCT.slug}-action-check-v1`;

/** The longest a device stays unlocked, however much it is used. */
export const UNLOCK_MAX_SECONDS = 12 * 3600;
/** How long without use before it locks: the choices, and the one a new lock starts with. */
export const LOCK_IDLE_CHOICES: readonly number[] = [300, 600, 900];
export const LOCK_IDLE_DEFAULT = 300;
/** COSE algorithm numbers: ES256, and RS256 (Windows Hello often uses it). */
export const PASSKEY_ALGS: readonly number[] = [-7, -257];

/** The device's passkey as it was registered. `public_key` is its SubjectPublicKeyInfo. */
export interface PasskeyKey {
  credential_id: string;
  public_key: string;
  alg: number;
  rp_id: string;
  origin: string;
  /** The authenticator's signature counter when last recorded; 0 when it keeps none. */
  sign_count: number;
}

/** A passkey's answer to a challenge, all base64url. */
export interface PasskeyAssertion {
  credential_id: string;
  authenticator_data: string;
  client_data_json: string;
  signature: string;
}

export interface UnlockProof {
  nonce: string;
  issued_at: UnixSeconds;
  assertion: PasskeyAssertion;
}

export interface LockStatement extends PasskeyKey {
  purpose: typeof LOCK_PURPOSE;
  v: 1;
  device_id: Uuid;
  issued_at: UnixSeconds;
}

export interface LockOffStatement {
  purpose: typeof LOCK_OFF_PURPOSE;
  v: 1;
  device_id: Uuid;
  credential_id: string;
  issued_at: UnixSeconds;
}

/** "This passkey is mine", signed by the device's signing key. */
export interface SignedLock {
  lock: LockStatement;
  signature: string;
}

/** "Stop asking for it": signed by the signing key and answered by the passkey itself. */
export interface SignedLockOff {
  lock_off: LockOffStatement;
  signature: string;
  check: PasskeyAssertion;
}

export type LockNotice = SignedLock | SignedLockOff;

/** What a device with the lock on attaches, beside the signature, to what it sends a PC. */
export interface DeviceProof {
  unlock: UnlockProof;
  /** Only with a risky allow: the answer to a challenge that includes that exact reply. */
  check?: PasskeyAssertion;
  /** The device's lock statement, so a PC that has not heard of the lock yet learns it here. */
  lock?: SignedLock;
}

const B64 = /^[A-Za-z0-9_-]+$/;
const b64 = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && B64.test(v);
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const exactly = (x: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));

export function parseAssertion(x: unknown): PasskeyAssertion | null {
  if (!isPlainObject(x) || !exactly(x, ['credential_id', 'authenticator_data', 'client_data_json', 'signature'])) return null;
  if (!b64(x['credential_id'], 1400) || !b64(x['authenticator_data'], 1000) || !b64(x['client_data_json'], 2000) || !b64(x['signature'], 700)) return null;
  return x as unknown as PasskeyAssertion;
}

export function parseUnlockProof(x: unknown): UnlockProof | null {
  if (!isPlainObject(x) || !exactly(x, ['nonce', 'issued_at', 'assertion'])) return null;
  const assertion = parseAssertion(x['assertion']);
  if (!b64(x['nonce'], 100) || !isNonNegativeInt(x['issued_at']) || !assertion) return null;
  return { nonce: x['nonce'], issued_at: x['issued_at'], assertion };
}

const KEY_FIELDS = ['credential_id', 'public_key', 'alg', 'rp_id', 'origin', 'sign_count'];

export function parseSignedLock(x: unknown): SignedLock | null {
  if (!isPlainObject(x) || !exactly(x, ['lock', 'signature']) || !b64(x['signature'], 200)) return null;
  const l = x['lock'];
  if (!isPlainObject(l) || !exactly(l, [...KEY_FIELDS, 'purpose', 'v', 'device_id', 'issued_at'])) return null;
  if (l['purpose'] !== LOCK_PURPOSE || l['v'] !== 1 || !isUuid(l['device_id']) || !isNonNegativeInt(l['issued_at'])) return null;
  if (!b64(l['credential_id'], 1400) || !b64(l['public_key'], 1200) || typeof l['alg'] !== 'number' || !PASSKEY_ALGS.includes(l['alg'])) return null;
  if (!text(l['rp_id'], 253) || !text(l['origin'], 300) || !isNonNegativeInt(l['sign_count'])) return null;
  return x as unknown as SignedLock;
}

export function parseSignedLockOff(x: unknown): SignedLockOff | null {
  if (!isPlainObject(x) || !exactly(x, ['lock_off', 'signature', 'check']) || !b64(x['signature'], 200)) return null;
  const l = x['lock_off'];
  const check = parseAssertion(x['check']);
  if (!check || !isPlainObject(l) || !exactly(l, ['purpose', 'v', 'device_id', 'credential_id', 'issued_at'])) return null;
  if (l['purpose'] !== LOCK_OFF_PURPOSE || l['v'] !== 1 || !isUuid(l['device_id']) || !b64(l['credential_id'], 1400) || !isNonNegativeInt(l['issued_at'])) return null;
  return x as unknown as SignedLockOff;
}

export function parseLockNotice(x: unknown): LockNotice | null {
  return isPlainObject(x) && 'lock_off' in x ? parseSignedLockOff(x) : parseSignedLock(x);
}

export function parseDeviceProof(x: unknown): DeviceProof | null {
  if (!isPlainObject(x) || !Object.keys(x).every((k) => k === 'unlock' || k === 'check' || k === 'lock')) return null;
  const unlock = parseUnlockProof(x['unlock']);
  if (!unlock) return null;
  const check = x['check'] === undefined ? undefined : parseAssertion(x['check']);
  const lock = x['lock'] === undefined ? undefined : parseSignedLock(x['lock']);
  if (check === null || lock === null) return null;
  return { unlock, ...(check ? { check } : {}), ...(lock ? { lock } : {}) };
}

async function challengeOf(value: Record<string, unknown>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(canonicalJson(value))));
}

export const enrollChallenge = (c: { device_id: string; nonce: string }) => challengeOf({ purpose: LOCK_ENROLL_PURPOSE, device_id: c.device_id, nonce: c.nonce });

export const unlockChallenge = (c: { device_id: string; nonce: string; issued_at: number }) =>
  challengeOf({ purpose: UNLOCK_PURPOSE, device_id: c.device_id, nonce: c.nonce, issued_at: c.issued_at });

/** The whole reply envelope is in it, so the answer allows that one request and nothing else. */
export const riskyAllowChallenge = (c: { device_id: string; envelope: unknown }) =>
  challengeOf({ purpose: RISKY_ALLOW_PURPOSE, device_id: c.device_id, envelope: c.envelope });

/** One exact request to the server: method, path and body, with a nonce the server gave out once. */
export const actionChallenge = (c: { device_id: string; method: string; path: string; body: unknown; nonce: string }) =>
  challengeOf({ purpose: ACTION_CHECK_PURPOSE, device_id: c.device_id, method: c.method, path: c.path, body: c.body ?? null, nonce: c.nonce });

export const lockOffChallenge = (statement: LockOffStatement) => challengeOf({ ...statement });

/** ECDSA signatures come from an authenticator as DER; WebCrypto takes r and s side by side. */
export function derToRaw(der: Uint8Array): Uint8Array<ArrayBuffer> | null {
  let i = 0;
  const byte = (): number => der[i++] ?? -1;
  if (byte() !== 0x30) return null;
  let length = byte();
  if (length === 0x81) length = byte();
  if (length !== der.length - i) return null;
  const out = new Uint8Array(64);
  for (const offset of [0, 32]) {
    if (byte() !== 0x02) return null;
    let n = byte();
    if (n < 1 || n > 33 || i + n > der.length) return null;
    while (n > 32) {
      if (byte() !== 0) return null;
      n--;
    }
    out.set(der.subarray(i, i + n), offset + 32 - n);
    i += n;
  }
  return i === der.length ? out : null;
}

async function importPasskey(publicKey: string, alg: number): Promise<CryptoKey> {
  const spki = base64url.decode(publicKey);
  if (alg === -7) return crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (alg === -257) return crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  throw new TypeError('unsupported passkey algorithm');
}

export type PasskeyFailure = 'malformed' | 'other_credential' | 'wrong_type' | 'wrong_challenge' | 'wrong_origin' | 'wrong_site' | 'not_verified' | 'counter' | 'bad_signature';
export type PasskeyResult = { ok: true; sign_count: number } | { ok: false; why: PasskeyFailure };

const FLAG_PRESENT = 0x01;
const FLAG_VERIFIED = 0x04;
const FLAG_ATTESTED = 0x40;

interface ClientData {
  type?: unknown;
  challenge?: unknown;
  origin?: unknown;
  crossOrigin?: unknown;
}

/** The parts both a registration and an assertion must get right. */
async function checkCeremony(
  c: { client_data_json: string; authenticator_data: string; type: 'webauthn.get' | 'webauthn.create'; challenge: Uint8Array; rp_id: string; origin: string },
): Promise<{ ok: true; data: Uint8Array<ArrayBuffer>; client: Uint8Array<ArrayBuffer>; count: number } | { ok: false; why: PasskeyFailure }> {
  const no = (why: PasskeyFailure) => ({ ok: false as const, why });
  const client = base64url.decode(c.client_data_json);
  const data = base64url.decode(c.authenticator_data);
  const cd = JSON.parse(new TextDecoder().decode(client)) as ClientData;
  if (cd.type !== c.type) return no('wrong_type');
  if (cd.challenge !== base64url.encode(c.challenge)) return no('wrong_challenge');
  if (cd.origin !== c.origin || cd.crossOrigin === true) return no('wrong_origin');
  if (data.length < 37) return no('malformed');
  const site = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(c.rp_id)));
  if (!site.every((b, i) => data[i] === b)) return no('wrong_site');
  const flags = data[32]!;
  if (!(flags & FLAG_PRESENT) || !(flags & FLAG_VERIFIED)) return no('not_verified');
  return { ok: true, data, client, count: new DataView(data.buffer, data.byteOffset + 33, 4).getUint32(0) };
}

/**
 * Checks a passkey's answer: the credential, the ceremony type, the challenge, the origin and the
 * relying-party id, that the person was verified (not merely present), the signature, and the
 * signature counter. `counter` 'increasing' is for a fresh answer (a clone would repeat one);
 * 'not_below' is for an unlock proof, which the same device sends more than once. An authenticator
 * that keeps no counter reports 0 and is not judged by it. Never throws.
 */
export async function verifyAssertion(
  assertion: unknown,
  key: PasskeyKey,
  challenge: Uint8Array,
  counter: 'increasing' | 'not_below' = 'increasing',
): Promise<PasskeyResult> {
  const no = (why: PasskeyFailure): PasskeyResult => ({ ok: false, why });
  try {
    const a = parseAssertion(assertion);
    if (!a) return no('malformed');
    if (a.credential_id !== key.credential_id) return no('other_credential');
    const c = await checkCeremony({ ...a, type: 'webauthn.get', challenge, rp_id: key.rp_id, origin: key.origin });
    if (!c.ok) return no(c.why);
    if ((c.count > 0 || key.sign_count > 0) && (counter === 'increasing' ? c.count <= key.sign_count : c.count < key.sign_count)) return no('counter');
    const clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', c.client));
    const signed = new Uint8Array(c.data.length + clientHash.length);
    signed.set(c.data);
    signed.set(clientHash, c.data.length);
    const publicKey = await importPasskey(key.public_key, key.alg);
    const signature = base64url.decode(a.signature);
    let ok: boolean;
    if (key.alg === -7) {
      const raw = derToRaw(signature);
      ok = !!raw && (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, raw, signed));
    } else {
      ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, signature, signed);
    }
    return ok ? { ok: true, sign_count: c.count } : no('bad_signature');
  } catch {
    return no('malformed');
  }
}

export interface PasskeyRegistration {
  credential_id: string;
  public_key: string;
  alg: number;
  authenticator_data: string;
  client_data_json: string;
}

/**
 * Checks a newly made passkey: the ceremony as above, and that the authenticator data names this
 * credential. No attestation is asked for, so this does not prove what kind of authenticator made
 * it; it is the signed-in person's own device saying which key to check from now on.
 */
export async function verifyRegistration(
  r: PasskeyRegistration,
  expected: { challenge: Uint8Array; rp_id: string; origin: string },
): Promise<PasskeyResult> {
  const no = (why: PasskeyFailure): PasskeyResult => ({ ok: false, why });
  try {
    if (!b64(r.credential_id, 1400) || !b64(r.public_key, 1200) || !b64(r.authenticator_data, 4000) || !b64(r.client_data_json, 2000) || !PASSKEY_ALGS.includes(r.alg)) {
      return no('malformed');
    }
    const c = await checkCeremony({ client_data_json: r.client_data_json, authenticator_data: r.authenticator_data, type: 'webauthn.create', ...expected });
    if (!c.ok) return no(c.why);
    if (!(c.data[32]! & FLAG_ATTESTED) || c.data.length < 55) return no('malformed');
    const length = (c.data[53]! << 8) | c.data[54]!;
    if (base64url.encode(c.data.subarray(55, 55 + length)) !== r.credential_id) return no('other_credential');
    await importPasskey(r.public_key, r.alg);
    return { ok: true, sign_count: c.count };
  } catch {
    return no('malformed');
  }
}

/** A PC's or a server's memory of a device's lock. `on: false` keeps the time, so an old statement cannot turn it back on. */
export type LockRecord = ({ on: true } & PasskeyKey & { changed_at: number }) | { on: false; changed_at: number };

/**
 * What a lock notice does to the record held for a device whose signing key is `jwk`. Returns the
 * new record, or null when the notice changes nothing (not signed by that key, older than what is
 * held, or one that would need the passkey and does not have it).
 * Turning a lock off, or putting a different passkey in place of one, needs the old passkey.
 */
export async function applyLockNotice(held: LockRecord | undefined, notice: unknown, deviceId: string, jwk: PublicKeyJwk): Promise<LockRecord | null> {
  const parsed = parseLockNotice(notice);
  if (!parsed) return null;
  const statement = 'lock_off' in parsed ? parsed.lock_off : parsed.lock;
  if (statement.device_id !== deviceId || (held && statement.issued_at <= held.changed_at)) return null;
  if (!(await verifyCanonical(canonicalJson(statement), parsed.signature, jwk))) return null;
  if ('lock_off' in parsed) {
    if (held?.on) {
      const check = await verifyAssertion(parsed.check, held, await lockOffChallenge(parsed.lock_off), 'not_below');
      if (!check.ok) return null;
    }
    return { on: false, changed_at: statement.issued_at };
  }
  const l = parsed.lock;
  if (held?.on && (held.credential_id !== l.credential_id || held.public_key !== l.public_key)) return null;
  return { on: true, credential_id: l.credential_id, public_key: l.public_key, alg: l.alg, rp_id: l.rp_id, origin: l.origin, sign_count: l.sign_count, changed_at: l.issued_at };
}

export type ProofRefusal = 'not_unlocked' | 'not_confirmed';

/**
 * The PC's gate for a device whose lock is on. `proof` must hold the passkey's answer to an unlock
 * made within the last 12 hours. For a risky allow (`risky` is the reply envelope) it must also
 * hold an answer to that exact envelope. Never throws.
 */
export async function checkDeviceProof(c: {
  lock: PasskeyKey;
  deviceId: string;
  proof: unknown;
  now: UnixSeconds;
  risky?: unknown;
}): Promise<{ ok: true } | { ok: false; reason: ProofRefusal }> {
  const no = (reason: ProofRefusal) => ({ ok: false as const, reason });
  try {
    const proof = parseDeviceProof(c.proof);
    if (!proof) return no('not_unlocked');
    const u = proof.unlock;
    if (u.issued_at > c.now + 2 * MAX_CLOCK_SKEW_SECONDS || c.now - u.issued_at > UNLOCK_MAX_SECONDS) return no('not_unlocked');
    const unlocked = await verifyAssertion(u.assertion, c.lock, await unlockChallenge({ device_id: c.deviceId, nonce: u.nonce, issued_at: u.issued_at }), 'not_below');
    if (!unlocked.ok) return no('not_unlocked');
    if (c.risky !== undefined) {
      if (!proof.check) return no('not_confirmed');
      const checked = await verifyAssertion(proof.check, c.lock, await riskyAllowChallenge({ device_id: c.deviceId, envelope: c.risky }), 'not_below');
      if (!checked.ok) return no('not_confirmed');
    }
    return { ok: true };
  } catch {
    return no('not_unlocked');
  }
}
