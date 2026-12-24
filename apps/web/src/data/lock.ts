/**
 * The fingerprint or face lock: the browser's passkey calls and the server's lock routes. A passkey
 * here opens the app; it is not a way to sign in, and it never signs a reply (lib/device-signer.ts
 * does that, with its own key).
 */
import {
  actionChallenge,
  base64url,
  canonicalJson,
  enrollChallenge,
  LOCK_OFF_PURPOSE,
  LOCK_PURPOSE,
  lockOffChallenge,
  riskyAllowChallenge,
  unlockChallenge,
  type DeviceProof,
  type PasskeyAssertion,
  type ReplyEnvelope,
  type SignedLock,
} from '@/lib/core';
import { BRAND } from '@/lib/brand';
import { signStatement } from '@/lib/device-signer';
import {
  lockSnapshot,
  setLocked,
  setOff,
  setSignedOut,
  setUnlocked,
  unlockProofHere,
  unlockWords,
  updateRecord,
  type StoredLock,
} from '@/lib/lock-state';
import { nowSeconds } from '@/lib/time';
import { ApiError, apiFetch } from './http';
import { markFreshNeeded } from './session';

interface LockStatus {
  device_id: string;
  credential_id: string;
  rp_id: string;
  idle_seconds: number;
  locked: boolean;
}

const PROMPT_MS = 60_000;

/** True when this device has a fingerprint, face or Windows Hello a lock can use. */
export async function lockAvailable(): Promise<boolean> {
  try {
    return typeof PublicKeyCredential !== 'undefined' && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch {
    return false;
  }
}

const b64 = (b: ArrayBuffer | Uint8Array): string => base64url.encode(new Uint8Array(b));

function notConfirmed(): ApiError {
  return new ApiError('passkey_cancelled', `${unlockWords() === 'Windows Hello' ? 'Windows Hello' : 'Fingerprint or face'} was not confirmed. Nothing was changed.`, 0);
}

const offerKey = (deviceId: string) => `${BRAND.storagePrefix}-lock-offer-dismissed:${deviceId}`;

export function lockOfferDismissed(deviceId: string): boolean {
  try {
    return localStorage.getItem(offerKey(deviceId)) === '1';
  } catch {
    return false;
  }
}

export function dismissLockOffer(deviceId: string): void {
  try {
    localStorage.setItem(offerKey(deviceId), '1');
  } catch {
    // No storage: it shows again next time.
  }
}

/** One fingerprint or face, answering `challenge`. */
async function answer(challenge: Uint8Array<ArrayBuffer>, record: Pick<StoredLock, 'credential_id' | 'rp_id'>): Promise<PasskeyAssertion> {
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        challenge,
        rpId: record.rp_id,
        allowCredentials: [{ type: 'public-key', id: base64url.decode(record.credential_id), transports: ['internal'] }],
        userVerification: 'required',
        timeout: PROMPT_MS,
      },
    })) as PublicKeyCredential | null;
  } catch {
    throw notConfirmed();
  }
  if (!credential) throw notConfirmed();
  const r = credential.response as AuthenticatorAssertionResponse;
  return {
    credential_id: b64(credential.rawId),
    authenticator_data: b64(r.authenticatorData),
    client_data_json: b64(r.clientDataJSON),
    signature: b64(r.signature),
  };
}

const serverNonce = async (): Promise<string> => (await apiFetch<{ nonce: string }>('POST', '/me/lock/challenge', {})).nonce;

/** What the lock screen needs before the tap, so that the prompt follows the tap at once. */
export interface Ready {
  record: StoredLock;
  nonce: string;
  at: number;
}

/** Asks the server about this browser's lock. Null: there is none (the app then opens), or nobody is signed in. */
export async function prepareUnlock(): Promise<Ready | null> {
  const held = lockSnapshot().record;
  let status: LockStatus | null;
  try {
    status = (await apiFetch<{ lock: LockStatus | null }>('GET', held ? `/me/lock?device_id=${encodeURIComponent(held.device_id)}` : '/me/lock')).lock;
    if (!status) {
      setOff();
      return null;
    }
    const same = held?.credential_id === status.credential_id;
    const record: StoredLock = {
      device_id: status.device_id,
      credential_id: status.credential_id,
      rp_id: status.rp_id,
      idle_seconds: status.idle_seconds,
      statement: same ? held.statement : null,
    };
    return { record, nonce: await serverNonce(), at: Date.now() };
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      setSignedOut();
      return null;
    }
    throw e;
  }
}

/** The unlock: one fingerprint or face. */
export async function unlock(prepared: Ready | null): Promise<void> {
  const ready = prepared && Date.now() - prepared.at < 240_000 ? prepared : await prepareUnlock();
  if (!ready) return;
  const { record, nonce } = ready;
  const issued_at = nowSeconds();
  const assertion = await answer(await unlockChallenge({ device_id: record.device_id, nonce, issued_at }), record);
  await apiFetch('POST', '/me/lock/unlock', { device_id: record.device_id, nonce, issued_at, assertion });
  setUnlocked(record, { nonce, issued_at, assertion });
}

/** Turns the lock on: a new passkey on this device, then one unlock with it. */
export async function turnLockOn(deviceId: string): Promise<void> {
  const nonce = await serverNonce();
  const user = new TextEncoder().encode(deviceId);
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.create({
      publicKey: {
        rp: { id: window.location.hostname, name: 'DashLamp' },
        user: { id: user, name: 'DashLamp on this device', displayName: 'DashLamp on this device' },
        challenge: (await enrollChallenge({ device_id: deviceId, nonce })) as Uint8Array<ArrayBuffer>,
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        attestation: 'none',
        timeout: PROMPT_MS,
      },
    })) as PublicKeyCredential | null;
  } catch {
    throw notConfirmed();
  }
  const response = credential?.response as AuthenticatorAttestationResponse | undefined;
  const publicKey = response?.getPublicKey?.();
  if (!credential || !response || !publicKey) throw new ApiError('passkey_unsupported', `This browser cannot set up ${unlockWords()} for DashLamp. Nothing was changed.`, 0);
  const authData = response.getAuthenticatorData();
  const statement = {
    purpose: LOCK_PURPOSE,
    v: 1 as const,
    device_id: deviceId,
    credential_id: b64(credential.rawId),
    public_key: b64(publicKey),
    alg: response.getPublicKeyAlgorithm(),
    rp_id: window.location.hostname,
    origin: window.location.origin,
    sign_count: new DataView(authData).getUint32(33),
    issued_at: nowSeconds(),
  };
  const signed = { lock: statement, signature: await signStatement(canonicalJson(statement)) };
  const { lock } = await apiFetch<{ lock: LockStatus }>('POST', '/me/lock', {
    ...signed,
    nonce,
    registration: { authenticator_data: b64(authData), client_data_json: b64(response.clientDataJSON) },
  });
  const record: StoredLock = { device_id: deviceId, credential_id: lock.credential_id, rp_id: lock.rp_id, idle_seconds: lock.idle_seconds, statement: signed };
  // Answered: the card that offers the lock does not come back if it is later turned off.
  dismissLockOffer(deviceId);
  // On from here. The unlock that follows gives this tab the proof a computer asks for.
  updateRecord(record);
  setLocked();
  await unlock({ record, nonce: await serverNonce(), at: Date.now() });
}

/** A device paired again keeps its lock: the same passkey, stated again by the device's new key. */
export async function carryLockTo(deviceId: string): Promise<void> {
  const record = lockSnapshot().record;
  const old = record?.statement as SignedLock | null | undefined;
  if (!record || !old?.lock || record.device_id === deviceId) return;
  const statement = { ...old.lock, device_id: deviceId, issued_at: nowSeconds() };
  const signed = { lock: statement, signature: await signStatement(canonicalJson(statement)) };
  await apiFetch('POST', '/me/lock', signed);
  const next = { ...record, device_id: deviceId, statement: signed };
  updateRecord(next);
  await unlock({ record: next, nonce: await serverNonce(), at: Date.now() }).catch(() => undefined);
}

export async function turnLockOff(): Promise<void> {
  const record = lockSnapshot().record;
  if (!record) return;
  const lock_off = { purpose: LOCK_OFF_PURPOSE, v: 1 as const, device_id: record.device_id, credential_id: record.credential_id, issued_at: nowSeconds() };
  const check = await answer(await lockOffChallenge(lock_off), record);
  await apiFetch('POST', '/me/lock/off', { lock_off, signature: await signStatement(canonicalJson(lock_off)), check });
  setOff();
}

export async function setLockIdle(idle_seconds: number): Promise<void> {
  await apiFetch('PUT', '/me/lock/idle', { idle_seconds });
  const record = lockSnapshot().record;
  if (record) updateRecord({ ...record, idle_seconds });
}

/** The idle time or the 12 hours ran out: the page locks, and tells the server. */
export function lockNow(): void {
  setLocked();
  void apiFetch('POST', '/me/lock/lock', {}).catch(() => undefined);
}

/** The person is using the app. Sent at most once a minute by the caller. */
export function reportUse(): void {
  void apiFetch('POST', '/me/lock/use', {}).catch(() => undefined);
}

/**
 * The way back when the fingerprint or face no longer works: after a fresh sign-in, this device is
 * removed from the account, with its lock. It is paired again at a computer like a new one.
 */
export async function resetLock(): Promise<void> {
  const record = lockSnapshot().record;
  try {
    await apiFetch('POST', '/me/lock/reset', record ? { device_id: record.device_id } : {});
  } catch (e) {
    if (e instanceof ApiError && e.errorCode === 'fresh_sign_in_required') markFreshNeeded();
    throw e;
  }
  setOff();
}

/** What a message to a computer carries while the lock is on: the proof of this tab's unlock. */
export function deviceProof(): DeviceProof | undefined {
  const { status, record } = lockSnapshot();
  const unlockedBy = unlockProofHere() as DeviceProof['unlock'] | null;
  if (status !== 'unlocked' || !record || !unlockedBy) return undefined;
  const statement = record.statement as SignedLock | null;
  return { unlock: unlockedBy, ...(statement?.lock ? { lock: statement } : {}) };
}

/** The same, with one more fingerprint or face that answers for this exact allow of a high-risk step. */
export async function riskyProof(envelope: ReplyEnvelope): Promise<DeviceProof | undefined> {
  const proof = deviceProof();
  const record = lockSnapshot().record;
  if (!proof || !record) return proof;
  return { ...proof, check: await answer(await riskyAllowChallenge({ device_id: record.device_id, envelope }), record) };
}

/**
 * For a step the server guards with one more fingerprint or face (trusting a device, rules,
 * confirming a computer's code): the header that answers for this exact request. Nothing while the
 * lock is off.
 */
export async function checkHeader(method: string, path: string, body?: unknown): Promise<Record<string, string> | undefined> {
  const { status, record } = lockSnapshot();
  if (status === 'off' || !record) return undefined;
  const nonce = await serverNonce();
  const sent = body === undefined ? null : (JSON.parse(JSON.stringify(body)) as unknown);
  const challenge = await actionChallenge({ device_id: record.device_id, method, path: `/api/v1${path.split('?')[0]}`, body: sent, nonce });
  const assertion = await answer(challenge, record);
  return { 'x-dashlamp-check': base64url.encode(new TextEncoder().encode(JSON.stringify({ nonce, assertion }))) };
}
