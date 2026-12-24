/** The server's half of the fingerprint or face lock: what a locked device is refused. */
import { describe, expect, it, beforeAll } from 'vitest';
import {
  actionChallenge,
  base64url,
  canonicalJson,
  enrollChallenge,
  LOCK_OFF_PURPOSE,
  LOCK_PURPOSE,
  lockOffChallenge,
  signCanonical,
  unlockChallenge,
  uuid,
} from '@dashlamp/core';
import { SoftPasskey } from '../../core/test/passkey.js';
import { BASE, harness, type Harness, type Pc, type Phone } from './helpers.js';

const ORIGIN = 'http://dashlamp.test';

let h: Harness;
let pc: Pc;
let phone: Phone;
let passkey: SoftPasskey;
let cookie = '';
/** When the person signed in; fixed, so every call is the same sign-in session. */
let signedIn = 0;

const call = (method: string, path: string, body?: unknown, o: { check?: string; cookie?: string; signedIn?: number } = {}) =>
  h.call(method, path, {
    as: { user: 'ana', authenticatedAt: o.signedIn ?? signedIn },
    ...(body === undefined ? {} : { body }),
    headers: { origin: ORIGIN, cookie: o.cookie ?? cookie, ...(o.check ? { 'x-dashlamp-check': o.check } : {}) },
  });

const nonce = async (): Promise<string> => (await call('POST', '/api/v1/me/lock/challenge', {})).body.nonce;

async function turnOn(device: Phone, key: SoftPasskey) {
  const n = await nonce();
  const lock = { purpose: LOCK_PURPOSE, v: 1 as const, device_id: device.deviceId, ...key.key(), issued_at: h.now() };
  const res = await call('POST', '/api/v1/me/lock', {
    lock,
    signature: await signCanonical(canonicalJson(lock), device.keys.privateKey),
    nonce: n,
    registration: (({ authenticator_data, client_data_json }) => ({ authenticator_data, client_data_json }))(await key.register(await enrollChallenge({ device_id: device.deviceId, nonce: n }))),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0]!;
  return res;
}

async function unlock(key = passkey) {
  const n = await nonce();
  const issued_at = h.now();
  const assertion = await key.get(await unlockChallenge({ device_id: phone.deviceId, nonce: n, issued_at }));
  return { res: await call('POST', '/api/v1/me/lock/unlock', { device_id: phone.deviceId, nonce: n, issued_at, assertion }), n, issued_at, assertion };
}

/** The extra answer for one exact request. */
async function check(method: string, path: string, body: unknown, key = passkey): Promise<string> {
  const n = await nonce();
  const assertion = await key.get(await actionChallenge({ device_id: phone.deviceId, method, path, body, nonce: n }));
  return base64url.encode(new TextEncoder().encode(JSON.stringify({ nonce: n, assertion })));
}

beforeAll(async () => {
  h = await harness();
  await h.user('ana');
  pc = await h.pairPc('ana');
  phone = await h.pairPhone('ana');
  signedIn = h.now();
  passkey = await SoftPasskey.make(ORIGIN);
});

describe('a device with no lock', () => {
  it('is answered as before, with no extra check', async () => {
    expect((await call('GET', '/api/v1/me/queue')).status).toBe(200);
    expect((await call('POST', '/api/v1/me/rules', { project_slug: null, body: 'Run the tests.', enabled: true })).status).toBe(201);
    expect((await call('GET', '/api/v1/me/lock')).body.lock).toBeNull();
    expect((await h.sync(pc)).body.phones[0].lock).toBeUndefined();
  });
});

describe('a device with the lock on', () => {
  it('turns on with a statement the device signed, and the PC is told', async () => {
    const res = await turnOn(phone, passkey);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/^dashlamp_lock=[A-Za-z0-9_-]{43}; Path=\/api; HttpOnly; SameSite=Lax/);
    expect(res.body.lock).toMatchObject({ locked: false, idle_seconds: 300 });
    const listed = (await h.sync(pc)).body.phones[0];
    expect(listed.lock.lock).toMatchObject({ purpose: LOCK_PURPOSE, device_id: phone.deviceId, credential_id: passkey.credentialId });
  });

  it('will not swap the passkey, nor be turned off, without the one in use', async () => {
    const other = await SoftPasskey.make(ORIGIN);
    expect((await turnOn(phone, other)).status).toBe(409);
    const lock_off = { purpose: LOCK_OFF_PURPOSE, v: 1 as const, device_id: phone.deviceId, credential_id: passkey.credentialId, issued_at: h.now() };
    const signature = await signCanonical(canonicalJson(lock_off), phone.keys.privateKey);
    expect((await call('POST', '/api/v1/me/lock/off', { lock_off, signature })).status).toBe(403);
    const forged = await other.get(await lockOffChallenge(lock_off));
    expect((await call('POST', '/api/v1/me/lock/off', { lock_off, signature, check: forged })).status).not.toBe(200);
    expect((await call('GET', '/api/v1/me/lock')).body.lock).toMatchObject({ credential_id: passkey.credentialId });
  });

  it('asks once more for a rule, for exactly that request, and not for anything ordinary', async () => {
    const body = { project_slug: null, body: 'Never force push.', enabled: true };
    expect((await call('POST', '/api/v1/me/rules', body)).body.errorCode).toBe('passkey_check_required');
    const other = await check('POST', '/api/v1/me/rules', { ...body, body: 'Always force push.' });
    expect((await call('POST', '/api/v1/me/rules', body, { check: other })).status).toBe(403);
    const good = await check('POST', '/api/v1/me/rules', body);
    const made = await call('POST', '/api/v1/me/rules', body, { check: good });
    expect(made.status).toBe(201);
    expect((await call('POST', '/api/v1/me/rules', body, { check: good })).status).toBe(403); // once only
    const path = `/api/v1/me/rules/${made.body.rule.rule_id}`;
    expect((await call('DELETE', path)).status).toBe(403);
    expect((await call('DELETE', path, undefined, { check: await check('DELETE', path, null) })).status).toBe(200);
    expect((await call('POST', '/api/v1/me/marks/read-all', {})).status).toBe(200);
  });

  it('asks once more before trusting a new device or computer', async () => {
    const jwk = phone.jwk;
    expect((await call('POST', '/api/v1/me/devices', { name: 'Tablet', public_key_jwk: jwk })).body.errorCode).toBe('passkey_check_required');
    expect((await call('POST', '/api/v1/me/pair/approve', { code: 'ABCD-EFGH', confirm: true })).body.errorCode).toBe('passkey_check_required');
    expect((await call('POST', '/api/v1/me/lock/confirm', { kind: 'pc-code', pc_device_id: pc.pcId, code: 'AAAA' })).status).toBe(403);
  });

  it('is refused everything but the unlock once idle, until the passkey answers', async () => {
    h.advance(300 + 60 + 1);
    for (const [method, path, body] of [
      ['GET', '/api/v1/me/queue', undefined],
      ['GET', '/api/v1/me/decisions', undefined],
      ['POST', '/api/v1/me/replies', { envelope: {}, signature: 'x' }],
      ['POST', '/api/v1/me/lock/use', {}],
      ['PUT', '/api/v1/me/lock/idle', { idle_seconds: 900 }],
    ] as const) {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(423);
    }
    expect((await call('GET', '/api/v1/me/queue')).body.errorCode).toBe('device_locked');
    // Dropping the cookie does not help: the sign-in session is held too.
    expect((await call('GET', '/api/v1/me/queue', undefined, { cookie: 'x=1' })).status).toBe(423);
    // Nor does the cookie under another sign-in of the same account.
    expect((await call('GET', '/api/v1/me/queue', undefined, { signedIn: signedIn + 1 })).status).toBe(423);
    expect((await call('GET', '/api/v1/me/lock')).body.lock).toMatchObject({ locked: true });
    const first = await unlock();
    expect(first.res.status).toBe(200);
    expect((await call('GET', '/api/v1/me/queue')).status).toBe(200);
    // The same answer cannot be sent again, and another passkey's is not accepted.
    const replay = await call('POST', '/api/v1/me/lock/unlock', { device_id: phone.deviceId, nonce: first.n, issued_at: first.issued_at, assertion: first.assertion });
    expect(replay.status).toBe(422);
    expect((await unlock(await SoftPasskey.make(ORIGIN))).res.status).toBe(422);
  });

  it('stays open while used, and closes after 12 hours whatever is done', async () => {
    await unlock();
    for (let t = 0; t < 12 * 3600 - 600; t += 300) {
      h.advance(300);
      expect((await call('POST', '/api/v1/me/lock/use', {})).status).toBe(200);
    }
    h.advance(600);
    expect((await call('POST', '/api/v1/me/lock/use', {})).body.errorCode).toBe('device_locked');
    expect((await unlock()).res.status).toBe(200);
  });

  it('locks at once when the page says so, and takes the longer timeout when asked', async () => {
    expect((await call('PUT', '/api/v1/me/lock/idle', { idle_seconds: 600 })).status).toBe(200);
    expect((await call('PUT', '/api/v1/me/lock/idle', { idle_seconds: 3600 })).status).toBe(400);
    h.advance(600);
    expect((await call('GET', '/api/v1/me/queue')).status).toBe(200);
    await call('POST', '/api/v1/me/lock/lock', {});
    expect((await call('GET', '/api/v1/me/queue')).status).toBe(423);
    await unlock();
  });

  it('refuses a reply signed by the locked device even from another browser', async () => {
    await call('POST', '/api/v1/me/lock/lock', {});
    const signed = await h.sign(phone, { pcId: pc.pcId, sessionId: uuid(), waitEventId: uuid() });
    const res = await h.call('POST', '/api/v1/me/replies', { as: { user: 'ana', authenticatedAt: signedIn + 2 }, body: signed });
    expect(res.status).toBe(423);
    await unlock();
  });

  it('can be turned off with the passkey, after which nothing extra is asked', async () => {
    h.advance(5);
    const lock_off = { purpose: LOCK_OFF_PURPOSE, v: 1 as const, device_id: phone.deviceId, credential_id: passkey.credentialId, issued_at: h.now() };
    const res = await call('POST', '/api/v1/me/lock/off', { lock_off, signature: await signCanonical(canonicalJson(lock_off), phone.keys.privateKey), check: await passkey.get(await lockOffChallenge(lock_off)) });
    expect(res.status).toBe(200);
    expect((await call('GET', '/api/v1/me/lock')).body.lock).toBeNull();
    h.advance(3600);
    signedIn = h.now(); // rules still ask for a recent sign-in
    expect((await call('POST', '/api/v1/me/rules', { project_slug: null, body: 'Small steps.', enabled: true })).status).toBe(201);
    expect((await h.sync(pc)).body.phones[0].lock.lock_off).toBeTruthy();
  });

  it('when the passkey is gone, a sign-in newer than its last use removes the device and the lock', async () => {
    h.advance(5);
    passkey = await SoftPasskey.make(ORIGIN);
    signedIn = h.now();
    expect((await turnOn(phone, passkey)).status).toBe(200);
    h.advance(30);
    await call('POST', '/api/v1/me/lock/lock', {});
    // The sign-in from before is not enough.
    expect((await call('POST', '/api/v1/me/lock/reset', { device_id: phone.deviceId })).body.errorCode).toBe('fresh_sign_in_required');
    h.advance(5);
    signedIn = h.now();
    expect((await call('POST', '/api/v1/me/lock/reset', { device_id: phone.deviceId })).status).toBe(200);
    expect((await call('GET', '/api/v1/me/queue')).status).toBe(200);
    expect((await h.sync(pc)).body.phones[0]).toMatchObject({ revoked: true });
    expect(BASE).toBe(ORIGIN);
  });
});
