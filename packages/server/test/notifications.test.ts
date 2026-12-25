/**
 * Notifications through the real API: turning them on for a phone (signed by its key), who gets
 * a push and when (away, not at the desk, once per wait, one per session), the clear when a wait
 * closes (never to Apple), what a push service's answer does (410 deletes, slow never stalls the
 * PC), revoking, and a server without VAPID keys. Pushes go to a stand-in push service on this
 * machine that checks the VAPID token and decrypts every message with code written separately.
 */
import { generateSigningKeyPair, notifyRegistrationText, sha256Hex, signCanonical, type SessionSnapshot, type WaitSnapshot } from '@dashlamp/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptPush, startPushService, verifyVapid, type ReceivedPush, type StandinPushService, type StandinSubscription } from '../../e2e/src/pushservice.js';
import type { Logger, PushConfig, Services } from '../src/context.js';
import { listPushTargets, savePushSubscription } from '../src/data/push.js';
import { deliverNotices, waitPayload } from '../src/push/notify.js';
import { generateVapidKeys, topicFor, type PushMessage, type PushOutcome, type PushSender, type PushSubscriptionKeys } from '../src/push/webpush.js';
import { harness, session, wait, type Harness, type Pc, type Phone } from './helpers.js';

const VAPID = generateVapidKeys();
const SUBJECT = 'https://dashlamp.test';

let service: StandinPushService;
beforeAll(async () => {
  service = await startPushService();
});
afterAll(async () => {
  await service.close();
});

function pushConfig(extra: Partial<PushConfig> = {}): { push: PushConfig } {
  return { push: { vapidPublicKey: VAPID.publicKey, vapidPrivateKey: VAPID.privateKey, subject: SUBJECT, devExtraOrigin: service.origin, ...extra } };
}

interface TurnOnOptions {
  endpoint?: string;
  p256dh?: string;
  auth?: string;
  issuedAt?: number;
  signWith?: CryptoKey;
  /** Sign this endpoint but send `endpoint`. */
  signedEndpoint?: string;
  extra?: Record<string, unknown>;
}

async function turnOn(h: Harness, user: string, phone: Phone, sub: Pick<StandinSubscription, 'endpoint' | 'p256dh' | 'auth'>, o: TurnOnOptions = {}) {
  const r = {
    device_id: phone.deviceId,
    endpoint: o.endpoint ?? sub.endpoint,
    p256dh: o.p256dh ?? sub.p256dh,
    auth: o.auth ?? sub.auth,
    issued_at: o.issuedAt ?? h.now(),
  };
  const signature = await signCanonical(notifyRegistrationText({ ...r, endpoint: o.signedEndpoint ?? r.endpoint }), o.signWith ?? phone.keys.privateKey);
  return h.call('POST', '/api/v1/me/notifications', { as: { user }, body: { ...r, signature, ...o.extra } });
}

const open = (r: ReceivedPush, sub: StandinSubscription): any => JSON.parse(decryptPush(r.body, sub).toString('utf8'));

let n = 0;
/** A fresh person with a PC, a phone, and notifications on for that phone. */
async function person(h: Harness): Promise<{ user: string; pc: Pc; phone: Phone; sub: StandinSubscription }> {
  const user = await h.user(`person-${++n}`);
  const pc = await h.pairPc(user);
  const phone = await h.pairPhone(user);
  const sub = service.newSubscription();
  const res = await turnOn(h, user, phone, sub);
  if (res.status !== 201) throw new Error(`turn on ${res.status} ${res.text}`);
  return { user, pc, phone, sub };
}

/** A question wait, shaped as the hook sends one. */
function ask(sessionId: string, question = 'Which option should I use?', openedAt?: number): WaitSnapshot {
  return wait(sessionId, { ...(openedAt !== undefined ? { opened_at: openedAt } : {}), kind: 'question', assistant_excerpt: question, detail: { questions: [{ question, options: [{ label: 'First' }, { label: 'Second' }] }] } });
}

async function syncOk(h: Harness, pc: Pc, away: boolean, sessions: SessionSnapshot[], waits: WaitSnapshot[]) {
  const res = await h.sync(pc, { away, sessions, waits });
  expect(res.status, res.text).toBe(200);
  return res;
}

describe('turning notifications on and off', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness({ config: pushConfig() });
  });

  it('says they are available, with the key a browser subscribes with', async () => {
    const user = await h.user('reader');
    const res = await h.call('GET', '/api/v1/me/notifications', { as: { user } });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, available: true, public_key: VAPID.publicKey, subscriptions: [] });
    expect((await h.call('GET', '/api/v1/me/notifications')).status).toBe(401);
  });

  it('turns them on for a paired phone, with a registration signed by its key', async () => {
    const { user, phone, sub } = await person(h);
    const list = await h.call('GET', '/api/v1/me/notifications', { as: { user } });
    expect(list.body.subscriptions).toEqual([{ device_id: phone.deviceId, endpoint_hash: await sha256Hex(sub.endpoint), created_at: h.now() }]);
    // A new address for the same phone replaces the old one.
    const next = service.newSubscription();
    h.advance(5);
    const again = await turnOn(h, user, phone, next);
    expect(again.status).toBe(201);
    expect(again.body.subscription.endpoint_hash).toBe(await sha256Hex(next.endpoint));
    const rows = await h.sql<{ endpoint: string }>('select endpoint from public.push_subscriptions where owner_id = $1', [user]);
    expect(rows.map((r) => r.endpoint)).toEqual([next.endpoint]);
  });

  it('refuses an address that is not on a known push service, and stores nothing', async () => {
    const user = await h.user('ssrf');
    const phone = await h.pairPhone(user);
    const sub = service.newSubscription();
    const otherPort = sub.endpoint.replace(/:(\d+)\//, (_m, p) => `:${Number(p) + 1}/`);
    for (const endpoint of [
      'https://evil.example/push/1',
      'https://169.254.169.254/latest/meta-data/iam',
      'https://fcm.googleapis.com.evil.example/fcm/send/1',
      'http://fcm.googleapis.com/fcm/send/1',
      'https://fcm.googleapis.com:8443/fcm/send/1',
      otherPort,
      sub.endpoint.replace('127.0.0.1', 'localhost'),
      'file:///etc/passwd',
    ]) {
      const res = await turnOn(h, user, phone, sub, { endpoint });
      expect(res.status, endpoint).toBe(400);
      expect(res.body.errorCode).toBe('push_service_not_allowed');
    }
    // Request data cannot widen the list: extra fields are refused outright.
    const widened = await turnOn(h, user, phone, sub, { endpoint: 'https://evil.example/push/1', extra: { allowed_origin: 'https://evil.example' } });
    expect(widened.status).toBe(400);
    expect(widened.body.errorCode).toBe('unknown_field');
    expect(await h.sql('select 1 from public.push_subscriptions where owner_id = $1', [user])).toHaveLength(0);
  });

  it('refuses a registration that this phone did not sign, or signed for something else', async () => {
    const user = await h.user('forger');
    const phone = await h.pairPhone(user);
    const sub = service.newSubscription();
    const stranger = await generateSigningKeyPair();

    const otherKey = await turnOn(h, user, phone, sub, { signWith: stranger.privateKey });
    expect([otherKey.status, otherKey.body.errorCode]).toEqual([422, 'bad_signature']);
    const swapped = await turnOn(h, user, phone, sub, { signedEndpoint: service.newSubscription().endpoint });
    expect([swapped.status, swapped.body.errorCode]).toEqual([422, 'bad_signature']);
    const stale = await turnOn(h, user, phone, sub, { issuedAt: h.now() - 600 });
    expect([stale.status, stale.body.errorCode]).toEqual([422, 'clock_skew']);
    const offCurve = await turnOn(h, user, phone, sub, { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url') });
    expect([offCurve.status, offCurve.body.errorCode]).toEqual([400, 'invalid_push_keys']);
    const shortAuth = await turnOn(h, user, phone, sub, { auth: 'AAAAAAAAAAAAAAAAAAAA' });
    expect([shortAuth.status, shortAuth.body.errorCode]).toEqual([400, 'invalid_push_keys']);

    const unknown = await turnOn(h, user, { ...phone, deviceId: '00000000-0000-4000-8000-000000000000' }, sub);
    expect([unknown.status, unknown.body.errorCode]).toEqual([404, 'unknown_device']);
    const pc = await h.pairPc(user);
    const asPc = await turnOn(h, user, { ...phone, deviceId: pc.pcId }, sub);
    expect([asPc.status, asPc.body.errorCode]).toEqual([404, 'unknown_device']);

    const someoneElse = await h.user('someone-else');
    const theirPhone = await h.pairPhone(someoneElse);
    const notMine = await turnOn(h, user, theirPhone, sub);
    expect([notMine.status, notMine.body.errorCode]).toEqual([404, 'unknown_device']);

    expect((await h.call('DELETE', `/api/v1/me/devices/${phone.deviceId}`, { as: { user } })).status).toBe(200);
    const revoked = await turnOn(h, user, phone, sub);
    expect([revoked.status, revoked.body.errorCode]).toEqual([403, 'revoked_device']);

    const signedOut = await h.call('POST', '/api/v1/me/notifications', { body: {} });
    expect(signedOut.status).toBe(401);
    expect(await h.sql('select 1 from public.push_subscriptions where owner_id in ($1, $2)', [user, someoneElse])).toHaveLength(0);
  });

  it('an address another account holds is refused; on the same account it moves to the newer device', async () => {
    const a = await person(h);
    const b = await h.user(`person-${++n}`);
    const bPhone = await h.pairPhone(b);
    const taken = await turnOn(h, b, bPhone, a.sub);
    expect([taken.status, taken.body.errorCode]).toEqual([409, 'notifications_address_taken']);

    const aSecond = await h.pairPhone(a.user, 'Same browser, paired again');
    expect((await turnOn(h, a.user, aSecond, a.sub)).status).toBe(201);
    const rows = await h.sql<{ device_id: string }>('select device_id from public.push_subscriptions where owner_id = $1', [a.user]);
    expect(rows.map((r) => r.device_id)).toEqual([aSecond.deviceId]);
  });

  it('turning off removes only that device, twice is fine, and nobody can remove another account\'s', async () => {
    const a = await person(h);
    const b = await person(h);
    const fromB = await h.call('DELETE', `/api/v1/me/notifications/${a.phone.deviceId}`, { as: { user: b.user } });
    expect(fromB.status).toBe(200);
    expect(await h.sql('select 1 from public.push_subscriptions where owner_id = $1', [a.user])).toHaveLength(1);

    for (let i = 0; i < 2; i++) {
      const off = await h.call('DELETE', `/api/v1/me/notifications/${a.phone.deviceId}`, { as: { user: a.user } });
      expect(off.status).toBe(200);
      expect(off.body).toEqual({ ok: true, device_id: a.phone.deviceId, notifications: false });
    }
    expect(await h.sql('select 1 from public.push_subscriptions where owner_id = $1', [a.user])).toHaveLength(0);
    expect(await h.sql('select 1 from public.push_subscriptions where owner_id = $1', [b.user])).toHaveLength(1);
    expect((await h.call('DELETE', `/api/v1/me/notifications/not-a-uuid`, { as: { user: a.user } })).status).toBe(404);
  });

  it('revoking a device removes its address', async () => {
    const a = await person(h);
    expect((await h.call('DELETE', `/api/v1/me/devices/${a.phone.deviceId}`, { as: { user: a.user } })).status).toBe(200);
    expect(await h.sql('select 1 from public.push_subscriptions where owner_id = $1', [a.user])).toHaveLength(0);
    const s = session();
    await syncOk(h, a.pc, true, [s], [ask(s.session_id)]);
    expect(service.for(a.sub)).toHaveLength(0);
  });
});

describe('who is told, and when', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness({ config: pushConfig() });
  });

  it('PC away, a session asks: exactly one push, signed for this push service, decrypting to a short message', async () => {
    const { pc, sub } = await person(h);
    const s = session({ title: 'Fix the login page' });
    const w = ask(s.session_id, 'SECRET-QUESTION-TEXT: which database password?');
    const res = await syncOk(h, pc, true, [s], [w]);
    expect(Object.keys(res.body).sort()).toEqual(['conversation_requests', 'events', 'file_requests', 'looking_for_seconds', 'mark', 'mark_key', 'ok', 'pc_device_id', 'phones', 'read_marks', 'replies', 'rules', 'server_time']);

    const got = service.for(sub);
    expect(got).toHaveLength(1);
    const r = got[0]!;
    expect(r.headers['content-encoding']).toBe('aes128gcm');
    expect(r.headers['urgency']).toBe('high');
    expect(r.headers['ttl']).toBe(String(4 * 3600));
    expect(r.headers['topic']).toBe(topicFor(pc.pcId, s.session_id));
    const vapid = verifyVapid(r.headers['authorization'], service.origin, h.now());
    expect(vapid.publicKey).toBe(VAPID.publicKey);
    expect(vapid.claims.sub).toBe(SUBJECT);
    expect(open(r, sub)).toEqual({
      v: 1,
      type: 'wait',
      session_id: s.session_id,
      title: 'dashlamp needs you',
      body: 'SECRET-QUESTION-TEXT: which database password?',
      url: `/app/session/${s.session_id}`,
      tag: `session-${s.session_id}`,
      level: 1,
      badge: 1,
    });
    // Only the first words of the question, never the detail with its options.
    expect(decryptPush(r.body, sub).toString('utf8')).not.toContain('First');

    // Later syncs with the same wait: nothing more.
    await syncOk(h, pc, true, [s], [w]);
    h.advance(600);
    await syncOk(h, pc, true, [s], [w]);
    expect(service.for(sub)).toHaveLength(1);
  });

  it('at the desk: nothing; when the PC turns away with the wait still open: the push, once', async () => {
    const { pc, sub } = await person(h);
    const s = session({ title: 'Refactor the queue' });
    const w = wait(s.session_id, { kind: 'permission', opened_at: h.now() });
    await syncOk(h, pc, false, [s], [w]);
    await syncOk(h, pc, false, [s], [w]);
    expect(service.for(sub)).toHaveLength(0);
    await syncOk(h, pc, true, [s], [w]);
    expect(service.for(sub)).toHaveLength(1);
    expect(open(service.for(sub)[0]!, sub)).toMatchObject({ title: 'dashlamp needs you', body: 'I can use the first or the second option. Which one?' });
    await syncOk(h, pc, false, [s], [w]);
    await syncOk(h, pc, true, [s], [w]);
    expect(service.for(sub)).toHaveLength(1);
  });

  it('says what kind of wait it is, with one notification per session', async () => {
    const { pc, sub } = await person(h);
    const a = session({ title: 'Session A' });
    const b = session({ title: 'Session B' });
    const c = session({ title: 'Session C' });
    await syncOk(h, pc, true, [a, b, c], [
      wait(a.session_id, { kind: 'permission' }),
      wait(b.session_id, { kind: 'stop' }),
      wait(c.session_id, { kind: 'stop' }),
      ask(c.session_id),
    ]);
    const msgs = service.for(sub).map((r) => ({ m: open(r, sub), topic: r.headers['topic'] }));
    expect(msgs).toHaveLength(3);
    const byId = new Map(msgs.map((x) => [x.m.session_id, x]));
    expect(byId.get(a.session_id)!.m.title).toBe('dashlamp needs you');
    expect(byId.get(b.session_id)!.m.title).toBe('dashlamp needs you');
    expect(byId.get(c.session_id)!.m.body).toBe('Which option should I use?');
    expect(new Set(msgs.map((x) => x.m.tag)).size).toBe(3);
    expect(new Set(msgs.map((x) => x.topic)).size).toBe(3);
  });

  it('shortens a long project name so the whole title stays within 30 characters', async () => {
    const { pc, sub } = await person(h);
    const s = session({ project_slug: 'a'.repeat(25) + '-and-then-more' });
    await syncOk(h, pc, true, [s], [ask(s.session_id)]);
    const title: string = open(service.for(sub)[0]!, sub).title;
    expect(title).toBe(`${'a'.repeat(19)}\u2026 needs you`);
  });

  it('a closed wait that was announced gets a clear; one nobody was told about does not', async () => {
    const { pc, sub } = await person(h);
    const s = session({ title: 'Answered elsewhere' });
    const w = ask(s.session_id, undefined, h.now());
    await syncOk(h, pc, true, [s], [w]);
    await syncOk(h, pc, true, [s], []);
    const got = service.for(sub);
    expect(got).toHaveLength(2);
    expect(open(got[1]!, sub)).toEqual({ v: 1, type: 'clear', session_id: s.session_id, tag: `session-${s.session_id}`, badge: expect.any(Number) });
    expect(got[1]!.headers['topic']).toBe(got[0]!.headers['topic']);

    // Opened and closed at the desk: never announced, so nothing to clear.
    const quiet = session({ title: 'Handled at the desk' });
    const qw = ask(quiet.session_id, undefined, h.now());
    await syncOk(h, pc, false, [quiet], [qw]);
    await syncOk(h, pc, false, [quiet], []);
    await syncOk(h, pc, true, [quiet], []);
    expect(service.for(sub)).toHaveLength(2);
  });

  it('a session that moves from one announced wait to the next gets the new notice, not a clear', async () => {
    const { pc, sub } = await person(h);
    const s = session({ title: 'Busy session' });
    await syncOk(h, pc, true, [s], [ask(s.session_id)]);
    await syncOk(h, pc, true, [s], [wait(s.session_id, { kind: 'permission' })]);
    const types = service.for(sub).map((r) => open(r, sub));
    expect(types.map((m) => m.type)).toEqual(['wait', 'wait']);
    expect(types[1].title).toBe('dashlamp needs you');
  });

  it('a 410 from the push service deletes the address, and later waits do not try it', async () => {
    const { user, pc, sub } = await person(h);
    service.answer(sub.path, 410);
    const s = session();
    await syncOk(h, pc, true, [s], [ask(s.session_id)]);
    expect(service.for(sub).map((r) => r.status)).toEqual([410]);
    expect((await h.call('GET', '/api/v1/me/notifications', { as: { user } })).body.subscriptions).toEqual([]);
    const t = session();
    await syncOk(h, pc, true, [s, t], [ask(t.session_id)]);
    expect(service.for(sub)).toHaveLength(1);
  });

  it('other failures keep the address', async () => {
    const { user, pc, sub } = await person(h);
    service.answer(sub.path, 503);
    const s = session();
    await syncOk(h, pc, true, [s], [ask(s.session_id)]);
    expect(service.for(sub).map((r) => r.status)).toEqual([503]);
    expect((await h.call('GET', '/api/v1/me/notifications', { as: { user } })).body.subscriptions).toHaveLength(1);
  });

  it('a slow push service does not hold up the PC for more than about three seconds', async () => {
    const { user, pc, sub } = await person(h);
    service.delayMs = 8000;
    try {
      const s = session();
      const started = Date.now();
      await syncOk(h, pc, true, [s], [ask(s.session_id)]);
      const took = Date.now() - started;
      expect(took).toBeGreaterThanOrEqual(2500);
      expect(took).toBeLessThan(5000);
      expect(service.for(sub)).toHaveLength(1);
      expect((await h.call('GET', '/api/v1/me/notifications', { as: { user } })).body.subscriptions).toHaveLength(1);
    } finally {
      service.delayMs = 0;
    }
  });

  it('turning on later still announces waits that are open then', async () => {
    const user = await h.user(`person-${++n}`);
    const pc = await h.pairPc(user);
    const phone = await h.pairPhone(user);
    const s = session();
    const w = ask(s.session_id);
    await syncOk(h, pc, true, [s], [w]);
    const rows = await h.sql<{ notified_at: unknown }>('select notified_at from public.waits where owner_id = $1', [user]);
    expect(rows.map((r) => r.notified_at)).toEqual([null]);
    const sub = service.newSubscription();
    expect((await turnOn(h, user, phone, sub)).status).toBe(201);
    await syncOk(h, pc, true, [s], [w]);
    expect(service.for(sub)).toHaveLength(1);
  });

  it('every phone of the owner gets one; nobody else\'s phone does', async () => {
    const a = await person(h);
    const second = await h.pairPhone(a.user, 'Tablet');
    const secondSub = service.newSubscription();
    expect((await turnOn(h, a.user, second, secondSub)).status).toBe(201);
    const b = await person(h);
    const s = session();
    await syncOk(h, a.pc, true, [s], [ask(s.session_id)]);
    expect(service.for(a.sub)).toHaveLength(1);
    expect(service.for(secondSub)).toHaveLength(1);
    expect(service.for(b.sub)).toHaveLength(0);
  });
});

describe('Apple endpoints', () => {
  it('get a quiet replacement under the same tag instead of a silent clear (Apple revokes subscriptions for pushes that show nothing)', async () => {
    const h = await harness({ config: pushConfig() });
    const user = await h.user('apple-owner');
    const pc = await h.pairPc(user);
    const iphone = await h.pairPhone(user, 'iPhone');
    const android = await h.pairPhone(user, 'Pixel');
    const apple = { endpoint: 'https://web.push.apple.com/QGx-test-only', p256dh: generateVapidKeys().publicKey, auth: 'AAAAAAAAAAAAAAAAAAAAAA' };
    const fcm = { endpoint: 'https://fcm.googleapis.com/fcm/send/test-only', p256dh: generateVapidKeys().publicKey, auth: 'AAAAAAAAAAAAAAAAAAAAAA' };
    await savePushSubscription(user, h.db, { deviceId: iphone.deviceId, ...apple, now: h.now() });
    await savePushSubscription(user, h.db, { deviceId: android.deviceId, ...fcm, now: h.now() });

    // A sender that records instead of sending: these addresses are not to be called from a test.
    const sent: Array<{ endpoint: string; type: string; title?: string; level?: number }> = [];
    const sender: PushSender = {
      publicKey: VAPID.publicKey,
      async send(target: PushSubscriptionKeys, message: PushMessage): Promise<PushOutcome> {
        const pl = message.payload as { type: string; title?: string; level?: number };
        sent.push({ endpoint: target.endpoint, type: pl.type, title: pl.title, level: pl.level });
        return { ok: true, status: 201 };
      },
    };
    const logged: Array<[string, Record<string, unknown> | undefined]> = [];
    const svc = { db: h.db, log: { info: (m: string, f?: Record<string, unknown>) => logged.push([m, f]), warn() {}, error() {} }, push: { sender, devOrigin: null, timeoutMs: 3000 } } as unknown as Services;
    const targets = await listPushTargets(user, h.db);
    await deliverNotices(svc, user, {
      pcId: pc.pcId,
      jobs: targets.map((target) => ({ target, session_id: '11111111-1111-4111-8111-111111111111', payload: waitPayload({ session_id: '11111111-1111-4111-8111-111111111111', kind: 'question', title: 'T', excerpt: null, showQuestion: true }, 1) })),
      clears: ['33333333-3333-4333-8333-333333333333'],
      badge: 1,
    });
    // Every push to the iPhone shows something: the closed wait's notification is replaced, not cleared.
    expect(sent.filter((x) => x.endpoint === apple.endpoint).map((x) => x.type)).toEqual(['wait', 'result']);
    expect(sent.find((x) => x.endpoint === apple.endpoint && x.type === 'result')).toMatchObject({ title: 'Answered', level: 2 });
    expect(sent.filter((x) => x.endpoint === fcm.endpoint).map((x) => x.type).sort()).toEqual(['clear', 'wait']);
    // The server says what it sent, in numbers only.
    expect(logged).toEqual([['push', { sent: 4, failed: 0, removed: 0, kinds: { notify: { attempted: 2, ok: 2 }, clear: { attempted: 1, ok: 1 }, settled: { attempted: 1, ok: 1 } } }]]);

    // Attempted and succeeded are counted apart, and result take-downs count the same way.
    logged.length = 0;
    sender.send = async (): Promise<PushOutcome> => ({ ok: false, gone: false, status: 500, reason: 'status_500' });
    await deliverNotices(svc, user, {
      pcId: pc.pcId,
      jobs: [],
      clears: [],
      resultClears: [iphone, android].map((p) => ({ device_id: p.deviceId, session_id: '33333333-3333-4333-8333-333333333333', read: true })),
      badge: 0,
    });
    expect(logged[0]![1]).toMatchObject({ sent: 0, failed: 2, kinds: { notify: { attempted: 0, ok: 0 }, clear: { attempted: 1, ok: 0 }, settled: { attempted: 1, ok: 0 } } });
  });
});

describe('attention events: Failed and New results (contract section 6)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness({ config: pushConfig() });
  });
  const done = (over: Record<string, unknown> = {}) => {
    const at = h.now() - 20;
    return session({ status: 'IDLE', title: 'Made-up job', finished_at: at, unread_since: at, ran_seconds: 900, ...over } as never);
  };
  const setPrefs = async (user: string, phone: Phone, prefs: Record<string, unknown>) => {
    const r = await h.call('PUT', `/api/v1/me/notify-prefs/${phone.deviceId}`, { as: { user }, body: { level1: true, level2: true, quiet: null, muted: [], watch: [], ...prefs } });
    expect(r.status, r.text).toBe(200);
  };

  it('a long turn that finished while away is pushed once, with the app-icon count; a short one is not', async () => {
    const { user, pc, sub } = await person(h);
    const long = done();
    const short = done({ ran_seconds: 30, title: 'Quick one' });
    await syncOk(h, pc, true, [long, short], []);
    const got = service.for(sub);
    expect(got).toHaveLength(1);
    expect(open(got[0]!, sub)).toMatchObject({ type: 'result', session_id: long.session_id, title: 'dashlamp finished', body: 'Ran 15 min. Tap to read the results.', level: 2, badge: 2 });
    // Level 2 is not urgent and goes stale sooner; level 1 asks the push service to wake the phone.
    expect(got[0]!.headers['urgency']).toBe('normal');
    expect(got[0]!.headers['ttl']).toBe(String(2 * 3600));
    // Once per event, however often it is reported.
    await syncOk(h, pc, true, [long, short], []);
    h.advance(900);
    await syncOk(h, pc, true, [long, short], []);
    expect(service.for(sub)).toHaveLength(1);
    // A failure is level 1: pushed whatever it ran.
    const bad = done({ failed: true, ran_seconds: 3, title: 'Broke' });
    await syncOk(h, pc, true, [long, short, bad], []);
    expect(open(service.for(sub)[1]!, sub)).toMatchObject({ title: 'dashlamp failed', body: 'Stopped on an error after 3 s.', level: 1 });
    expect(service.for(sub)[1]!.headers['urgency']).toBe('high');
    expect(user).toBeTruthy();
  });

  it('at the desk: a result is never pushed; a failure only after ten unanswered minutes', async () => {
    const { pc, sub } = await person(h);
    const long = done();
    const bad = done({ failed: true, title: 'Broke at the desk' });
    await syncOk(h, pc, false, [long, bad], []);
    expect(service.for(sub)).toHaveLength(0);
    h.advance(601);
    await syncOk(h, pc, false, [long, bad], []);
    const got = service.for(sub).map((r) => open(r, sub).title);
    expect(got).toEqual(['dashlamp failed']);
  });

  it('a phone that asked to be told at the PC gets a failure at once, a result still waits for being away', async () => {
    const { user, pc, phone, sub } = await person(h);
    await setPrefs(user, phone, { atDesk: true });
    const long = done();
    const bad = done({ failed: true, title: 'Broke at the desk' });
    await syncOk(h, pc, false, [long, bad], []);
    const got = service.for(sub);
    expect(got.map((r) => open(r, sub).title)).toEqual(['dashlamp failed']);
    expect(got[0]!.headers['urgency']).toBe('high');
  });

  it('with "Show the question in notifications" off, the body says only that there is something to read', async () => {
    const { user, pc, phone, sub } = await person(h);
    await setPrefs(user, phone, { showQuestion: false });
    const s = session({ title: 'Fix the login page' });
    await syncOk(h, pc, true, [s], [ask(s.session_id, 'SECRET-QUESTION-TEXT: which password?')]);
    const m = open(service.for(sub)[0]!, sub);
    expect(m).toMatchObject({ title: 'dashlamp needs you', body: 'Open DashLamp to read it.' });
    expect(JSON.stringify(m)).not.toContain('SECRET');
    expect(m).not.toHaveProperty('icon');
    expect(m).not.toHaveProperty('image');
  });

  it('a result that was sent is taken down once when it is read, or when the session moves on', async () => {
    const { pc, sub } = await person(h);
    const read = done({ title: 'Read at the PC' });
    const again = done({ title: 'Given more work' });
    await syncOk(h, pc, true, [read, again], []);
    expect(service.for(sub)).toHaveLength(2);
    const after = [{ ...read, unread_since: null }, { ...again, status: 'WORKING' as const }];
    await syncOk(h, pc, true, after, []);
    await syncOk(h, pc, true, after, []);
    const clears = service.for(sub).slice(2).map((r) => open(r, sub));
    expect(clears.map((c) => c.type)).toEqual(['clear', 'clear']);
    expect(clears.map((c) => c.session_id).sort()).toEqual([read.session_id, again.session_id].sort());
  });

  it('a read result is not pushed, and a stale one (hours old) is left alone', async () => {
    const { pc, sub } = await person(h);
    await syncOk(h, pc, true, [done({ unread_since: null }), done({ finished_at: h.now() - 5 * 3600, unread_since: h.now() - 5 * 3600 })], []);
    expect(service.for(sub)).toHaveLength(0);
  });

  it('a session that is only idle with an open stop wait (an older PC program) sends nothing', async () => {
    const { pc, sub } = await person(h);
    const s = session({ status: 'IDLE' });
    await syncOk(h, pc, true, [s], [wait(s.session_id)]);
    expect(service.for(sub)).toHaveLength(0);
  });

  it('level 2 off, muted session, quiet hours and watch each do what they say, per phone', async () => {
    const { user, pc, phone, sub } = await person(h);
    await setPrefs(user, phone, { level2: false });
    await syncOk(h, pc, true, [done()], []);
    expect(service.for(sub)).toHaveLength(0);

    const muted = done({ title: 'Muted one', failed: true });
    await setPrefs(user, phone, { muted: [muted.session_id] });
    await syncOk(h, pc, true, [muted], []);
    expect(service.for(sub)).toHaveLength(0);

    // Quiet hours around now (UTC), then the same event goes out once they end.
    const hour = new Date(h.now() * 1000).getUTCHours();
    const q = { start: `${String(hour).padStart(2, '0')}:00`, end: `${String((hour + 1) % 24).padStart(2, '0')}:00`, tz: 'UTC' };
    await setPrefs(user, phone, { quiet: q });
    const bad = done({ failed: true, title: 'During quiet hours' });
    await syncOk(h, pc, true, [bad], []);
    expect(service.for(sub)).toHaveLength(0);
    await setPrefs(user, phone, { quiet: null });
    await syncOk(h, pc, true, [bad], []);
    expect(service.for(sub).map((r) => open(r, sub).title)).toEqual(['dashlamp failed']);

    // Watching: a short result is treated as level 1, once, and the watch ends.
    const w = done({ ran_seconds: 4, title: 'Watched' });
    await setPrefs(user, phone, { level2: false, watch: [w.session_id] });
    await syncOk(h, pc, true, [w], []);
    expect(service.for(sub).map((r) => open(r, sub).title)).toEqual(['dashlamp failed', 'dashlamp finished']);
    expect((await h.call('GET', `/api/v1/me/notify-prefs/${phone.deviceId}`, { as: { user } })).body.prefs.watch).toEqual([]);
  });

  it('sends one visible test push to a phone that has notifications on, and says so plainly when it has not', async () => {
    const { user, phone, sub } = await person(h);
    const r = await h.call('POST', `/api/v1/me/notifications/${phone.deviceId}/test`, { as: { user } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ device_id: phone.deviceId, sent: true, reason: null });
    const got = service.for(sub);
    expect(got).toHaveLength(1);
    const msg = open(got[0]!, sub);
    expect(msg).toMatchObject({ type: 'test', url: '/app' });
    expect(String(msg.body).length).toBeGreaterThan(10);
    // Not on for this phone: a plain 404 with words, not a silent nothing.
    const other = await h.user('no-sub');
    const p2 = await h.pairPhone(other);
    const none = await h.call('POST', `/api/v1/me/notifications/${p2.deviceId}/test`, { as: { user: other } });
    expect(none.status).toBe(404);
    expect(none.body.errorCode).toBe('notifications_not_on');
    // Not another account's phone.
    expect((await h.call('POST', `/api/v1/me/notifications/${phone.deviceId}/test`, { as: { user: other } })).status).toBe(404);
  });

  it('a session is watched or quiet, never both: a watch wins, whether sent together or stored that way', async () => {
    const { user, phone } = await person(h);
    const sid = '22222222-2222-4222-8222-222222222222';
    const path = `/api/v1/me/notify-prefs/${phone.deviceId}`;
    const put = await h.call('PUT', path, { as: { user }, body: { level1: true, level2: true, quiet: null, muted: [sid], watch: [sid] } });
    expect(put.status).toBe(200);
    expect(put.body.prefs).toMatchObject({ muted: [], watch: [sid] });
    expect((await h.call('GET', path, { as: { user } })).body.prefs).toMatchObject({ muted: [], watch: [sid] });
  });

  it('with no push keys nothing is sent and the settings still save', async () => {
    const bare = await harness();
    const user = await bare.user('nokeys');
    const pc = await bare.pairPc(user);
    const phone = await bare.pairPhone(user);
    expect((await bare.sync(pc, { sessions: [session({ status: 'IDLE', finished_at: 1, unread_since: 1, ran_seconds: 900 } as never)] })).status).toBe(200);
    const r = await bare.call('PUT', `/api/v1/me/notify-prefs/${phone.deviceId}`, { as: { user }, body: { level1: false, level2: true, quiet: null, muted: [], watch: [] } });
    expect(r.status).toBe(200);
  });
});

describe('a push service that is down', () => {
  it('does not fail the sync', async () => {
    const down = await startPushService();
    const h = await harness({ config: { push: { ...pushConfig().push, devExtraOrigin: down.origin } } });
    const user = await h.user('down');
    const pc = await h.pairPc(user);
    const phone = await h.pairPhone(user);
    const sub = down.newSubscription();
    expect((await turnOn(h, user, phone, sub)).status).toBe(201);
    await down.close(); // now nothing listens there: connection refused
    const s = session();
    const started = Date.now();
    await syncOk(h, pc, true, [s], [ask(s.session_id)]);
    expect(Date.now() - started).toBeLessThan(3500);
    expect((await h.call('GET', '/api/v1/me/notifications', { as: { user } })).body.subscriptions).toHaveLength(1);
  });
});

describe('a server without VAPID keys', () => {
  it('says notifications are unavailable, refuses to turn them on, and everything else works', async () => {
    const h = await harness();
    const user = await h.user('no-keys');
    const pc = await h.pairPc(user);
    const phone = await h.pairPhone(user);
    expect((await h.call('GET', '/api/v1/me/notifications', { as: { user } })).body).toEqual({ ok: true, available: false, public_key: null, subscriptions: [] });
    const on = await turnOn(h, user, phone, service.newSubscription());
    expect([on.status, on.body.errorCode]).toEqual([409, 'notifications_unavailable']);
    expect((await h.call('DELETE', `/api/v1/me/notifications/${phone.deviceId}`, { as: { user } })).status).toBe(200);
    const s = session();
    const res = await syncOk(h, pc, true, [s], [ask(s.session_id)]);
    expect(res.body.ok).toBe(true);
    const rows = await h.sql<{ notified_at: unknown }>('select notified_at from public.waits where owner_id = $1', [user]);
    expect(rows.map((r) => r.notified_at)).toEqual([null]);
    const queue = await h.call('GET', '/api/v1/me/queue', { as: { user } });
    expect(queue.status).toBe(200);
  });

  it('bad keys or a subject that is not https switch notifications off, with a log line, and the API still runs', async () => {
    const other = generateVapidKeys();
    for (const push of [
      { ...pushConfig().push, vapidPrivateKey: other.privateKey },
      { ...pushConfig().push, vapidPublicKey: 'not-a-key' },
      { ...pushConfig().push, subject: 'mailto:someone@example.com' },
      { ...pushConfig().push, subject: 'http://dashlamp.test' },
    ]) {
      const errors: string[] = [];
      const log: Logger = { info() {}, warn() {}, error: (m) => errors.push(m) };
      const h = await harness({ config: { push }, log });
      const user = await h.user('misconfigured');
      expect((await h.call('GET', '/api/v1/me/notifications', { as: { user } })).body.available).toBe(false);
      expect(errors.join(' ')).toMatch(/notifications are off/);
      expect(errors.join(' ')).not.toContain(VAPID.privateKey);
      const pc = await h.pairPc(user);
      expect((await h.sync(pc, {})).status).toBe(200);
    }
  });

  it('a dev origin that is not on this machine is a startup error', async () => {
    await expect(harness({ config: { push: { ...pushConfig().push, devExtraOrigin: 'https://evil.example:443' } } })).rejects.toThrow(/devExtraOrigin/);
    await expect(harness({ config: { push: { ...pushConfig().push, devExtraOrigin: 'http://10.1.2.3:8080' } } })).rejects.toThrow(/devExtraOrigin/);
  });
});
