/** The PC's own check of a device with the fingerprint or face lock on. */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  LOCK_PURPOSE,
  riskyAllowChallenge,
  signCanonical,
  unlockChallenge,
  type DeviceProof,
  type ReplyEnvelope,
  type SignedLock,
} from '@dashlamp/core';
import { SoftPasskey } from '../../core/test/passkey.js';
import { TrustStore } from '../src/stores.js';
import { cleanupTemps, hookRequest, sleep, startHarness, waitFor, type Harness } from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';
import { shown } from './helpers/phone.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
});
afterAll(cleanupTemps);

const P = claudePayloads();
const now = () => Math.floor(Date.now() / 1000);

async function statement(passkey: SoftPasskey): Promise<SignedLock> {
  const lock = { purpose: LOCK_PURPOSE, v: 1 as const, device_id: h!.phone.deviceId, ...passkey.key(), issued_at: now() - 100 };
  return { lock, signature: await signCanonical(canonicalJson(lock), h!.phone.signingKey) };
}

/** A lock turned on for the harness's phone, as the server lists it to the PC. */
async function lockedPhone(): Promise<SoftPasskey> {
  h = await startHarness();
  const passkey = await SoftPasskey.make();
  h.cloud.phones = [{ ...h.phone.listing(), lock: await statement(passkey) }];
  await h.daemon.syncNow();
  return passkey;
}

async function unlockAt(passkey: SoftPasskey, issued_at = now()) {
  const nonce = 'bm9uY2U';
  return { nonce, issued_at, assertion: await passkey.get(await unlockChallenge({ device_id: h!.phone.deviceId, nonce, issued_at })) };
}

async function permission(command: string) {
  await h!.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
  const payload = { ...P.permission, tool_name: 'Bash', tool_input: { command, description: 'Run it' } };
  const req = hookRequest(h!.pipe, { t: 'hook', adapter: 'claude-code', event: 'PermissionRequest', payload });
  let settled = false;
  void req.result.then(() => (settled = true));
  const wait = await waitFor(() => h!.cloudWait('permission'));
  return { wait, req, settled: () => settled, to: { ...(await shown(wait)), pc_device_id: h!.cloud.pcDeviceId } };
}

async function send(envelope: ReplyEnvelope, proof?: DeviceProof | unknown): Promise<string> {
  await h!.daemon.processReplies([{ ...(await h!.phone.sign(envelope)), ...(proof ? { proof } : {}) }]);
  await sleep(40);
  const ack = [...h!.daemon.buildSyncRequest(true).acks, ...h!.cloud.acks].find((a) => a.reply_id === envelope.reply_id);
  return ack ? (ack.result === 'delivered' ? 'delivered' : (ack as { reason: string }).reason) : 'no answer';
}

describe('a reply from a device with the lock on', () => {
  it('is refused with no proof or an old one, and accepted with an unlock from the last 12 hours', async () => {
    const passkey = await lockedPhone();
    const t = await permission('npm test');
    expect(t.wait.detail.risk).toBeUndefined();
    const allow = () => h!.phone.envelope(t.to, 'permission_allow');
    expect(await send(allow())).toBe('not_unlocked');
    expect(await send(allow(), { unlock: await unlockAt(passkey, now() - 13 * 3600) })).toBe('not_unlocked');
    expect(await send(allow(), { unlock: await unlockAt(await SoftPasskey.make()) })).toBe('not_unlocked');
    expect(t.settled()).toBe(false);
    // An ordinary allow asks for nothing beyond the unlock.
    expect(await send(allow(), { unlock: await unlockAt(passkey, now() - 3600) })).toBe('delivered');
    expect(await t.req.result).toMatchObject({ behavior: 'allow' });
  });

  it('is marked high-risk by the PC, and allowing it takes the answer for that reply', async () => {
    const passkey = await lockedPhone();
    const t = await permission('rm -rf ./build');
    expect(t.wait.detail.risk).toBe('Deletes files or folders');
    const unlock = await unlockAt(passkey);
    const first = h!.phone.envelope(t.to, 'permission_allow');
    expect(await send(first, { unlock })).toBe('not_confirmed');
    const second = h!.phone.envelope(t.to, 'permission_allow');
    const forFirst = await passkey.get(await riskyAllowChallenge({ device_id: h!.phone.deviceId, envelope: first }));
    expect(await send(second, { unlock, check: forFirst })).toBe('not_confirmed');
    expect(t.settled()).toBe(false);
    const third = h!.phone.envelope(t.to, 'permission_allow');
    const check = await passkey.get(await riskyAllowChallenge({ device_id: h!.phone.deviceId, envelope: third }));
    expect(await send(third, { unlock, check })).toBe('delivered');
  });

  it('a deny asks for nothing extra, even of a high-risk request', async () => {
    const passkey = await lockedPhone();
    const t = await permission('git push --force');
    expect(await send(h!.phone.envelope(t.to, 'permission_deny', { text: 'no' }), { unlock: await unlockAt(passkey) })).toBe('delivered');
    expect(await t.req.result).toMatchObject({ behavior: 'deny' });
  });

  it('learns of a lock from the message itself, and keeps it across a restart and a second trust', async () => {
    h = await startHarness();
    const passkey = await SoftPasskey.make();
    const lock = await statement(passkey);
    const t = await permission('npm test');
    expect(await send(h.phone.envelope(t.to, 'permission_allow'), { unlock: await unlockAt(passkey, now() - 13 * 3600), lock })).toBe('not_unlocked');
    const stored = new TrustStore(h.home);
    expect(stored.get(h.phone.deviceId)?.lock).toMatchObject({ on: true, credential_id: passkey.credentialId });
    const held = stored.get(h.phone.deviceId)!;
    stored.trust({ device_id: held.device_id, name: held.name, jwk: held.jwk, fingerprint: held.fingerprint, trusted_at: held.trusted_at });
    expect(new TrustStore(h.home).get(h.phone.deviceId)?.lock).toMatchObject({ on: true });
    stored.untrust(h.phone.deviceId);
    expect(new TrustStore(h.home).get(h.phone.deviceId)).toBeUndefined();
  });

  it('with no lock, a reply needs no proof', async () => {
    h = await startHarness();
    const t = await permission('rm -rf ./build');
    expect(await send(h.phone.envelope(t.to, 'permission_allow'))).toBe('delivered');
  });
});
