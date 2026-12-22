/**
 * The Web Push building blocks in src/push/webpush.ts: the encryption against the worked example
 * in RFC 8291 Appendix A, a round trip decrypted by separately written code (the stand-in push
 * service the e2e rig also uses), the VAPID token, the host allowlist, and what a send does with
 * each kind of answer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPushSender,
  devPushOrigin,
  encryptPayload,
  fromB64url,
  generateVapidKeys,
  isAppleEndpoint,
  isUsableP256dh,
  loadVapidKeys,
  MAX_PAYLOAD_BYTES,
  pushEndpointProblem,
  topicFor,
  vapidAuthorization,
  type PushMessage,
} from '../src/push/webpush.js';
import { decryptPush, startPushService, verifyVapid, type StandinPushService } from '../../e2e/src/pushservice.js';

const b = (s: string): Buffer => Buffer.from(s, 'base64url');

/** RFC 8291 Appendix A, verbatim. */
const RFC = {
  plaintext: 'V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_' +
    'yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

describe('encryption (RFC 8291)', () => {
  it('reproduces the worked example in RFC 8291 Appendix A byte for byte', () => {
    const body = encryptPayload(b(RFC.plaintext), b(RFC.uaPublic), b(RFC.auth), { salt: b(RFC.salt), senderPrivateKey: b(RFC.asPrivate) });
    // 86 header + 41 plaintext + 1 delimiter + 16 tag. (The RFC's request line says
    // Content-Length: 145, but its own base64url body decodes to 144 bytes; the body is what counts.)
    expect(body.length).toBe(144);
    expect(b(RFC.body).length).toBe(144);
    expect(body.subarray(21, 86).toString('base64url')).toBe(RFC.asPublic);
    expect(body.toString('base64url')).toBe(RFC.body);
  });

  it('the example decrypts with the browser side of the example (checks the stand-in too)', () => {
    const plain = decryptPush(b(RFC.body), { privateKey: b(RFC.uaPrivate), p256dh: RFC.uaPublic, auth: RFC.auth });
    expect(plain.toString('utf8')).toBe('When I grow up, I want to be a watermelon');
  });

  it('round trip: a fresh key and salt every time, decrypted with the subscriber key', async () => {
    const service = await startPushService();
    try {
      const sub = service.newSubscription();
      const text = JSON.stringify({ v: 1, type: 'wait', body: 'Ünïcödé session ✓ is asking a question' });
      const one = encryptPayload(Buffer.from(text), b(sub.p256dh), b(sub.auth));
      const two = encryptPayload(Buffer.from(text), b(sub.p256dh), b(sub.auth));
      expect(one.equals(two)).toBe(false);
      expect(one.subarray(0, 16).equals(two.subarray(0, 16))).toBe(false); // salt
      expect(one.readUInt32BE(16)).toBe(4096);
      expect(one[20]).toBe(65);
      expect(decryptPush(one, sub).toString('utf8')).toBe(text);
      expect(decryptPush(two, sub).toString('utf8')).toBe(text);
      // Someone else's key cannot read it.
      const other = service.newSubscription();
      expect(() => decryptPush(one, { ...other, p256dh: sub.p256dh })).toThrow();
    } finally {
      await service.close();
    }
  });

  it('refuses a payload larger than one record and malformed keys', () => {
    const k = generateVapidKeys();
    const ua = b(k.publicKey);
    expect(() => encryptPayload(Buffer.alloc(MAX_PAYLOAD_BYTES + 1), ua, Buffer.alloc(16))).toThrow(/too large/);
    expect(() => encryptPayload(Buffer.from('x'), ua.subarray(1), Buffer.alloc(16))).toThrow();
    expect(() => encryptPayload(Buffer.from('x'), ua, Buffer.alloc(15))).toThrow();
  });
});

describe('keys', () => {
  it('generates a pair that loads, and refuses mismatched or malformed pairs', () => {
    const a = generateVapidKeys();
    const c = generateVapidKeys();
    expect(fromB64url(a.publicKey, 65)?.[0]).toBe(4);
    expect(fromB64url(a.privateKey, 32)).not.toBeNull();
    expect(loadVapidKeys(a).publicKey).toBe(a.publicKey);
    expect(() => loadVapidKeys({ publicKey: a.publicKey, privateKey: c.privateKey })).toThrow(/not one key pair/);
    expect(() => loadVapidKeys({ publicKey: a.publicKey.slice(1), privateKey: a.privateKey })).toThrow(/VAPID_PUBLIC_KEY/);
    expect(() => loadVapidKeys({ publicKey: a.publicKey, privateKey: `${a.privateKey}AA` })).toThrow(/VAPID_PRIVATE_KEY/);
    expect(() => loadVapidKeys({ publicKey: a.publicKey, privateKey: Buffer.alloc(32).toString('base64url') })).toThrow();
  });

  it('reads base64url strictly (one spelling per value, exact length)', () => {
    expect(fromB64url('AAAAAAAAAAAAAAAAAAAAAA', 16)?.length).toBe(16);
    expect(fromB64url('AAAAAAAAAAAAAAAAAAAAAB', 16)).toBeNull(); // non-canonical trailing bits
    expect(fromB64url('AAAAAAAAAAAAAAAAAAAAAA==', 16)).toBeNull();
    expect(fromB64url('AAAAAAAAAAAAAAAAAAAA+/', 16)).toBeNull();
    expect(fromB64url('AAAAAAAAAAAAAAAAAAAA', 16)).toBeNull();
  });

  it('accepts only a real P-256 point as a browser key', () => {
    expect(isUsableP256dh(generateVapidKeys().publicKey)).toBe(true);
    expect(isUsableP256dh(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'))).toBe(false);
    expect(isUsableP256dh(Buffer.concat([Buffer.from([2]), Buffer.alloc(64, 1)]).toString('base64url'))).toBe(false);
    expect(isUsableP256dh('short')).toBe(false);
  });
});

describe('VAPID (RFC 8292)', () => {
  it('signs an ES256 token for the push service origin that verifies with the public key', () => {
    const pair = generateVapidKeys();
    const now = 1_797_681_600;
    const { header, exp } = vapidAuthorization('https://fcm.googleapis.com', 'https://dashlamp.example', loadVapidKeys(pair), now);
    expect(exp).toBe(now + 12 * 3600);
    const check = verifyVapid(header, 'https://fcm.googleapis.com', now);
    expect(check.publicKey).toBe(pair.publicKey);
    expect(check.claims).toEqual({ aud: 'https://fcm.googleapis.com', exp, sub: 'https://dashlamp.example' });
    const [head] = header.slice('vapid t='.length).split('.');
    expect(JSON.parse(b(head!).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    // A different audience or a different key does not pass.
    expect(() => verifyVapid(header, 'https://updates.push.services.mozilla.com', now)).toThrow(/aud/);
    const forged = header.replace(pair.publicKey, generateVapidKeys().publicKey);
    expect(() => verifyVapid(forged, 'https://fcm.googleapis.com', now)).toThrow(/signature/);
  });
});

describe('where a push may go', () => {
  const allowed = [
    'https://fcm.googleapis.com/fcm/send/dQw4w9WgXcQ:APA91bHun4MxP5egoKMwt2KZFBaFUH',
    'https://FCM.googleapis.com/wp/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk',
    'https://web.push.apple.com/QGx3Yh0kAbc',
    'https://api.push.apple.com/3/device/abc',
    'https://wns2-sg2p.notify.windows.com/w/?token=BQYAAAB',
    'https://db5p.notify.windows.com/w/?token=x',
  ];
  const refused: Array<[string, string]> = [
    ['http://fcm.googleapis.com/fcm/send/x', 'not_https'],
    ['https://fcm.googleapis.com:8443/fcm/send/x', 'unusual_port'],
    ['https://user:secret@fcm.googleapis.com/fcm/send/x', 'has_credentials'],
    ['https://fcm.googleapis.com.evil.example/x', 'unknown_push_service'],
    ['https://fcm.googleapis.com./x', 'unknown_push_service'],
    ['https://evilfcm.googleapis.com/x', 'unknown_push_service'],
    ['https://googleapis.com/x', 'unknown_push_service'],
    ['https://push.apple.com/x', 'unknown_push_service'],
    ['https://web.push.apple.com.evil.example/x', 'unknown_push_service'],
    ['https://evil.example/?.push.apple.com', 'unknown_push_service'],
    ['https://evil.example#@fcm.googleapis.com/x', 'unknown_push_service'],
    ['https://notify.windows.com.evil.example/x', 'unknown_push_service'],
    ['https://169.254.169.254/latest/meta-data', 'unknown_push_service'],
    ['https://127.0.0.1/x', 'unknown_push_service'],
    ['https://localhost/x', 'unknown_push_service'],
    ['https://[::1]/x', 'unknown_push_service'],
    ['ftp://fcm.googleapis.com/x', 'not_https'],
    ['javascript:alert(1)', 'not_https'],
    ['not a url', 'not_a_url'],
    ['', 'missing'],
    [`https://fcm.googleapis.com/${'a'.repeat(2000)}`, 'too_long'],
  ];

  it.each(allowed)('allows %s', (endpoint) => {
    expect(pushEndpointProblem(endpoint, null)).toBeNull();
  });

  it.each(refused)('refuses %s', (endpoint, why) => {
    expect(pushEndpointProblem(endpoint, null)).toBe(why);
    expect(pushEndpointProblem(endpoint, 'http://127.0.0.1:4567')).toBe(why);
  });

  it('allows the dev origin only when one was given, and only that exact origin', () => {
    expect(pushEndpointProblem('http://127.0.0.1:4567/push/1', null)).toBe('not_https');
    expect(pushEndpointProblem('http://127.0.0.1:4567/push/1', 'http://127.0.0.1:4567')).toBeNull();
    expect(pushEndpointProblem('http://127.0.0.1:4568/push/1', 'http://127.0.0.1:4567')).toBe('not_https');
    expect(pushEndpointProblem('http://localhost:4567/push/1', 'http://127.0.0.1:4567')).toBe('not_https');
    expect(pushEndpointProblem('http://u:p@127.0.0.1:4567/push/1', 'http://127.0.0.1:4567')).toBe('has_credentials');
  });

  it('takes a dev origin only on the loopback address, with a port, and nothing else', () => {
    expect(devPushOrigin('http://127.0.0.1:4567')).toBe('http://127.0.0.1:4567');
    expect(devPushOrigin('http://127.0.0.1:4567/')).toBe('http://127.0.0.1:4567');
    expect(devPushOrigin('https://localhost:9443')).toBe('https://localhost:9443');
    expect(devPushOrigin('http://[::1]:4567')).toBe('http://[::1]:4567');
    for (const bad of [
      'http://127.0.0.1',
      'http://127.0.0.1:80',
      'http://10.0.0.5:4567',
      'http://169.254.169.254:80',
      'http://example.com:4567',
      'http://fcm.googleapis.com:443',
      'http://127.0.0.1:4567/push',
      'http://127.0.0.1:4567/?x=1',
      'http://u:p@127.0.0.1:4567',
      'file:///etc/passwd',
      'nonsense',
    ]) {
      expect(devPushOrigin(bad), bad).toBeNull();
    }
  });

  it('knows an Apple endpoint', () => {
    expect(isAppleEndpoint('https://web.push.apple.com/x')).toBe(true);
    expect(isAppleEndpoint('https://fcm.googleapis.com/x')).toBe(false);
    expect(isAppleEndpoint('https://push.apple.com.evil.example/x')).toBe(false);
    expect(isAppleEndpoint('garbage')).toBe(false);
  });

  it('makes a short, stable Topic per session', () => {
    const t = topicFor('pc-1', 'session-1');
    expect(t).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(topicFor('pc-1', 'session-1')).toBe(t);
    expect(topicFor('pc-1', 'session-2')).not.toBe(t);
  });
});

describe('sending', () => {
  let service: StandinPushService;
  const pair = generateVapidKeys();
  let now = 1_797_681_600;
  const message: PushMessage = { payload: { v: 1, type: 'wait', body: 'Fix the login page is asking a question' }, topic: topicFor('pc', 's'), ttlSeconds: 14400 };
  const sender = () => createPushSender({ keys: pair, subject: 'https://dashlamp.example', devOrigin: service.origin, now: () => now });
  const signal = () => AbortSignal.timeout(3000);

  beforeAll(async () => {
    service = await startPushService();
  });
  afterAll(async () => {
    await service.close();
  });

  it('posts one encrypted message with the right headers', async () => {
    const sub = service.newSubscription();
    const out = await sender().send(sub, message, signal());
    expect(out).toEqual({ ok: true, status: 201 });
    const got = service.for(sub);
    expect(got).toHaveLength(1);
    const r = got[0]!;
    expect(r.headers['content-encoding']).toBe('aes128gcm');
    expect(r.headers['content-type']).toBe('application/octet-stream');
    expect(r.headers['ttl']).toBe('14400');
    expect(r.headers['urgency']).toBe('high');
    expect(r.headers['topic']).toBe(message.topic);
    expect(verifyVapid(r.headers['authorization'], service.origin, now).claims.sub).toBe('https://dashlamp.example');
    expect(JSON.parse(decryptPush(r.body, sub).toString('utf8'))).toEqual(message.payload);
  });

  it('sends the urgency the message asks for, high when it says nothing', async () => {
    const sub = service.newSubscription();
    await sender().send(sub, { ...message, urgency: 'normal' }, signal());
    expect(service.for(sub)[0]!.headers['urgency']).toBe('normal');
  });

  it('reuses its token for a while, then makes a new one before it expires', async () => {
    const s = sender();
    const sub = service.newSubscription();
    await s.send(sub, message, signal());
    now += 3600;
    await s.send(sub, message, signal());
    now += 8 * 3600; // 9 hours in: 3 hours left, still reused
    await s.send(sub, message, signal());
    now += 2.5 * 3600; // 11.5 hours in: less than an hour left, renewed
    await s.send(sub, message, signal());
    const auth = service.for(sub).map((r) => r.headers['authorization']);
    expect(auth[0]).toBe(auth[1]);
    expect(auth[1]).toBe(auth[2]);
    expect(auth[3]).not.toBe(auth[2]);
    expect(verifyVapid(auth[3], service.origin, now).claims.exp).toBe(now + 12 * 3600);
  });

  it('reports 404 and 410 as gone, other failures as not gone', async () => {
    const s = sender();
    for (const [status, gone] of [
      [410, true],
      [404, true],
      [400, false],
      [413, false],
      [429, false],
      [500, false],
    ] as const) {
      const sub = service.newSubscription();
      service.answer(sub.path, status);
      expect(await s.send(sub, message, signal())).toEqual({ ok: false, gone, status, reason: `http_${status}` });
    }
  });

  it('never follows a redirect', async () => {
    const sub = service.newSubscription();
    const target = service.newSubscription();
    service.answer(sub.path, 307, { location: target.endpoint });
    const out = await sender().send(sub, message, signal());
    expect(out.ok).toBe(false);
    expect(service.for(target)).toHaveLength(0);
  });

  it('gives up at the deadline instead of waiting for a slow push service', async () => {
    const sub = service.newSubscription();
    service.delayMs = 5000;
    try {
      const started = Date.now();
      const out = await sender().send(sub, message, AbortSignal.timeout(500));
      expect(Date.now() - started).toBeLessThan(2000);
      expect(out).toEqual({ ok: false, gone: false, status: null, reason: 'timeout' });
    } finally {
      service.delayMs = 0;
    }
  });

  it('re-checks the address at send time and sends nothing to one that is not allowed', async () => {
    const sub = service.newSubscription();
    const before = service.received.length;
    for (const endpoint of ['https://evil.example/push', 'http://fcm.googleapis.com/x', sub.endpoint.replace(/:(\d+)\//, (_m, p) => `:${Number(p) + 1}/`)]) {
      const out = await sender().send({ ...sub, endpoint }, message, signal());
      expect(out.ok).toBe(false);
      expect(out.ok === false && out.reason.startsWith('endpoint_')).toBe(true);
    }
    // Without the dev origin, even the stand-in is refused.
    const strict = createPushSender({ keys: pair, subject: 'https://dashlamp.example', devOrigin: null, now: () => now });
    expect((await strict.send(sub, message, signal())).ok).toBe(false);
    expect(service.received.length).toBe(before);
  });

  it('refuses bad keys or a bad topic without sending', async () => {
    const sub = service.newSubscription();
    const s = sender();
    expect(await s.send({ ...sub, p256dh: 'AAAA' }, message, signal())).toMatchObject({ ok: false, reason: 'bad_keys' });
    expect(await s.send({ ...sub, auth: 'AAAA' }, message, signal())).toMatchObject({ ok: false, reason: 'bad_keys' });
    expect(await s.send(sub, { ...message, topic: 'has spaces' }, signal())).toMatchObject({ ok: false, reason: 'bad_topic' });
    expect(await s.send(sub, { ...message, topic: 'x'.repeat(33) }, signal())).toMatchObject({ ok: false, reason: 'bad_topic' });
    expect(service.for(sub)).toHaveLength(0);
  });
});
