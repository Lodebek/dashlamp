import { describe, expect, it } from 'vitest';
import {
  applyLockNotice,
  canonicalJson,
  checkDeviceProof,
  enrollChallenge,
  exportPublicJwk,
  generateSigningKeyPair,
  LOCK_OFF_PURPOSE,
  LOCK_PURPOSE,
  lockOffChallenge,
  riskyAllowChallenge,
  signCanonical,
  unlockChallenge,
  uuid,
  verifyAssertion,
  verifyRegistration,
  type LockRecord,
  type SignedLock,
  type UnlockProof,
} from '../src/index.js';
import { SoftPasskey } from './passkey.js';

const NOW = 1_800_000_000;
const DEVICE = uuid();
const challenge = (n: number) => new Uint8Array(32).fill(n);

describe('a passkey answer', () => {
  for (const alg of [-7, -257] as const) {
    it(`is accepted when every part matches (${alg === -7 ? 'ES256' : 'RS256'})`, async () => {
      const p = await SoftPasskey.make(undefined, alg);
      expect(await verifyAssertion(await p.get(challenge(1)), p.key(), challenge(1))).toEqual({ ok: true, sign_count: 1 });
    });
  }

  it('is refused for anything that does not match', async () => {
    const p = await SoftPasskey.make();
    const why = async (a: unknown, key = p.key(), c = challenge(1)) => {
      const r = await verifyAssertion(a, key, c);
      return r.ok ? 'ok' : r.why;
    };
    expect(await why(await p.get(challenge(2)))).toBe('wrong_challenge');
    expect(await why(await p.get(challenge(1), { origin: 'https://evil.test' }))).toBe('wrong_origin');
    expect(await why(await p.get(challenge(1), { rpId: 'evil.test' }))).toBe('wrong_site');
    expect(await why(await p.get(challenge(1), { type: 'webauthn.create' }))).toBe('wrong_type');
    // Present is not verified: a tap without fingerprint, face or PIN is not an unlock.
    expect(await why(await p.get(challenge(1), { flags: 0x01 }))).toBe('not_verified');
    expect(await why(await p.get(challenge(1), { flags: 0x04 }))).toBe('not_verified');
    expect(await why(await (await SoftPasskey.make()).get(challenge(1)))).toBe('other_credential');
    const forged = await p.get(challenge(1));
    const other = await p.get(challenge(1));
    expect(await why({ ...forged, signature: other.signature })).toBe('bad_signature');
    expect(await why({ ...forged, extra: 1 })).toBe('malformed');
    expect(await why(null)).toBe('malformed');
  });

  it('is refused when the signature counter does not move on', async () => {
    const p = await SoftPasskey.make();
    const a = await p.get(challenge(1)); // count 1
    expect(await verifyAssertion(a, p.key(1), challenge(1))).toMatchObject({ ok: false, why: 'counter' });
    expect(await verifyAssertion(a, p.key(1), challenge(1), 'not_below')).toMatchObject({ ok: true });
    expect(await verifyAssertion(a, p.key(2), challenge(1), 'not_below')).toMatchObject({ ok: false, why: 'counter' });
    // An authenticator that keeps no counter is not judged by it.
    expect(await verifyAssertion(await p.get(challenge(1), { count: 0 }), p.key(0), challenge(1))).toMatchObject({ ok: true });
  });

  it('a registration names its own credential and needs the person verified', async () => {
    const p = await SoftPasskey.make();
    const c = await enrollChallenge({ device_id: DEVICE, nonce: 'n' });
    const expected = { challenge: c, rp_id: p.rpId, origin: p.origin };
    expect(await verifyRegistration(await p.register(c), expected)).toMatchObject({ ok: true });
    expect(await verifyRegistration(await p.register(c, { flags: 0x41 }), expected)).toMatchObject({ ok: false });
    expect(await verifyRegistration({ ...(await p.register(c)), credential_id: 'AAAA' }, expected)).toMatchObject({ ok: false, why: 'other_credential' });
  });
});

async function device() {
  const keys = await generateSigningKeyPair();
  return { keys, jwk: await exportPublicJwk(keys.publicKey) };
}

async function lockOn(d: Awaited<ReturnType<typeof device>>, p: SoftPasskey, issued_at = NOW): Promise<SignedLock> {
  const lock = { purpose: LOCK_PURPOSE, v: 1 as const, device_id: DEVICE, ...p.key(), issued_at };
  return { lock, signature: await signCanonical(canonicalJson(lock), d.keys.privateKey) };
}

async function lockOff(d: Awaited<ReturnType<typeof device>>, p: SoftPasskey, checkedBy: SoftPasskey, issued_at: number) {
  const lock_off = { purpose: LOCK_OFF_PURPOSE, v: 1 as const, device_id: DEVICE, credential_id: p.credentialId, issued_at };
  return { lock_off, signature: await signCanonical(canonicalJson(lock_off), d.keys.privateKey), check: await checkedBy.get(await lockOffChallenge(lock_off)) };
}

describe('what a computer remembers about a lock', () => {
  it('takes it only from the trusted key, and lets go of it only with the passkey', async () => {
    const d = await device();
    const p = await SoftPasskey.make();
    const thief = await SoftPasskey.make();
    const on = await lockOn(d, p);
    expect(await applyLockNotice(undefined, await lockOn(await device(), p), DEVICE, d.jwk)).toBeNull();
    expect(await applyLockNotice(undefined, on, uuid(), d.jwk)).toBeNull();
    const held = (await applyLockNotice(undefined, on, DEVICE, d.jwk)) as LockRecord;
    expect(held).toMatchObject({ on: true, credential_id: p.credentialId });
    // Another passkey in its place, or "off" without the passkey, changes nothing.
    expect(await applyLockNotice(held, await lockOn(d, thief, NOW + 5), DEVICE, d.jwk)).toBeNull();
    expect(await applyLockNotice(held, await lockOff(d, p, thief, NOW + 5), DEVICE, d.jwk)).toBeNull();
    const off = (await applyLockNotice(held, await lockOff(d, p, p, NOW + 5), DEVICE, d.jwk)) as LockRecord;
    expect(off).toEqual({ on: false, changed_at: NOW + 5 });
    // The old "on" cannot be played back.
    expect(await applyLockNotice(off, on, DEVICE, d.jwk)).toBeNull();
  });
});

async function proofAt(p: SoftPasskey, issued_at: number): Promise<UnlockProof> {
  return { nonce: 'bm9uY2U', issued_at, assertion: await p.get(await unlockChallenge({ device_id: DEVICE, nonce: 'bm9uY2U', issued_at })) };
}

describe("a computer's check of what a locked device sends", () => {
  it('needs an unlock within 12 hours, by that passkey, for that device', async () => {
    const p = await SoftPasskey.make();
    const lock = p.key();
    const check = (proof: unknown) => checkDeviceProof({ lock, deviceId: DEVICE, proof, now: NOW });
    expect(await check(undefined)).toEqual({ ok: false, reason: 'not_unlocked' });
    const fresh = { unlock: await proofAt(p, NOW - 60) };
    expect(await check(fresh)).toEqual({ ok: true });
    expect(await check({ unlock: await proofAt(p, NOW - 12 * 3600 + 5) })).toEqual({ ok: true });
    expect(await check({ unlock: await proofAt(p, NOW - 12 * 3600 - 5) })).toEqual({ ok: false, reason: 'not_unlocked' });
    expect(await check({ unlock: await proofAt(p, NOW + 600) })).toEqual({ ok: false, reason: 'not_unlocked' });
    // The time is inside what was signed, so an old answer cannot be re-dated.
    const old = await proofAt(p, NOW - 13 * 3600);
    expect(await check({ unlock: { ...old, issued_at: NOW } })).toEqual({ ok: false, reason: 'not_unlocked' });
    expect(await checkDeviceProof({ lock, deviceId: uuid(), proof: fresh, now: NOW })).toMatchObject({ ok: false });
    expect(await check({ unlock: await proofAt(await SoftPasskey.make(), NOW) })).toMatchObject({ ok: false });
  });

  it('a high-risk allow needs the answer for that exact reply', async () => {
    const p = await SoftPasskey.make();
    const envelope = { reply_id: uuid(), action: 'permission_allow' };
    const unlock = await proofAt(p, NOW);
    const check = await p.get(await riskyAllowChallenge({ device_id: DEVICE, envelope }));
    const run = (proof: unknown, risky: unknown) => checkDeviceProof({ lock: p.key(), deviceId: DEVICE, proof, now: NOW, risky });
    expect(await run({ unlock }, envelope)).toEqual({ ok: false, reason: 'not_confirmed' });
    expect(await run({ unlock, check }, envelope)).toEqual({ ok: true });
    expect(await run({ unlock, check }, { ...envelope, reply_id: uuid() })).toEqual({ ok: false, reason: 'not_confirmed' });
  });
});
