/**
 * The reply relay (brief R1, R2, T1, T2, T5): a signed reply goes phone -> server -> PC, and the
 * phone learns what happened. The server checks what it can (defence in depth), stores the signed
 * bytes only while they are in flight, and wipes them the moment the PC answers.
 */
import { base64url, canonicalJson, uuid, verifyReply, waitDigest, type SignedReply } from '@dashlamp/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { harness, session, wait, type Harness, type Pc, type Phone } from './helpers.js';

let h: Harness;
let pc: Pc;
let phone: Phone;
const user = 'alice';
let s = session();
let stopWait = wait(s.session_id);

beforeEach(async () => {
  h = await harness();
  await h.user(user);
  pc = await h.pairPc(user);
  phone = await h.pairPhone(user);
  s = session();
  stopWait = wait(s.session_id);
  const r = await h.sync(pc, { sessions: [s], waits: [stopWait] });
  expect(r.status).toBe(200);
});

const target = () => ({ pcId: pc.pcId, sessionId: s.session_id, waitEventId: stopWait.wait_event_id });
const send = (signed: unknown, as: { user: string; authenticatedAt?: number } = { user }) => h.call('POST', '/api/v1/me/replies', { as, body: signed });
const status = (replyId: string) => h.call('GET', `/api/v1/me/replies/${replyId}`, { as: { user } });
const payloadStored = async (replyId: string) =>
  (await h.sql<{ stored: boolean }>('select signed is not null as stored from public.pending_replies where reply_id = $1', [replyId]))[0]!.stored;

describe('happy path', () => {
  it('queued -> the PC receives the exact signed bytes -> verifies -> acks delivered -> payload wiped', async () => {
    const signed = await h.sign(phone, target());
    const sent = await send(signed);
    expect(sent.status).toBe(201);
    expect(sent.body.reply).toMatchObject({ reply_id: signed.envelope.reply_id, status: 'queued', reason: null });
    expect(sent.body.reply.expires_at).toBeLessThanOrEqual(h.now() + 900);

    // The light poll and the sync both hand it over unchanged.
    const polled = await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token } });
    expect(polled.status).toBe(200);
    expect(polled.body.replies).toEqual([signed]);

    // The PC verifies with core, against the key it trusted (the phone's own key).
    const relayed = polled.body.replies[0] as SignedReply;
    const verdict = await verifyReply(relayed, {
      pcDeviceId: pc.pcId,
      now: h.now(),
      trustedDevices: (id) => (id === phone.deviceId ? { jwk: phone.jwk, revoked: false } : undefined),
      hasSeenReplyId: () => false,
      // What the PC holds for this wait: exactly what it uploaded.
      findOpenWait: (id) => (id === stopWait.wait_event_id ? { ...stopWait, kind: 'stop' } : undefined),
    });
    expect(verdict.ok).toBe(true);

    expect(await payloadStored(signed.envelope.reply_id)).toBe(true);
    const ack = await h.sync(pc, {
      sessions: [{ ...s, status: 'WORKING' }],
      waits: [],
      acks: [{ reply_id: signed.envelope.reply_id, result: 'delivered' }],
    });
    expect(ack.status).toBe(200);
    expect(ack.body.replies).toEqual([]);

    const after = await status(signed.envelope.reply_id);
    expect(after.body.reply).toMatchObject({ status: 'delivered', reason: null });
    expect(after.body.reply.settled_at).toBe(h.now());
    expect(await payloadStored(signed.envelope.reply_id)).toBe(false);
  });

  it('a permission allow and a question answer go through the same way', async () => {
    const ps = session({ status: 'PERMISSION' });
    const pw = wait(ps.session_id, { kind: 'permission', detail: { tool: 'Bash', summary: 'npm test' } });
    const qs = session({ status: 'QUESTION' });
    const qw = wait(qs.session_id, {
      kind: 'question',
      detail: { questions: [{ question: 'Which database?', options: [{ label: 'PostgreSQL' }, { label: 'SQLite' }] }] },
    });
    await h.sync(pc, { sessions: [s, ps, qs], waits: [stopWait, pw, qw] });
    const allow = await h.sign(phone, { pcId: pc.pcId, sessionId: ps.session_id, waitEventId: pw.wait_event_id }, { action: 'permission_allow', payload: {} });
    const answer = await h.sign(
      phone,
      { pcId: pc.pcId, sessionId: qs.session_id, waitEventId: qw.wait_event_id },
      { action: 'question_answer', payload: { answers: { 'Which database?': 'PostgreSQL' } } },
    );
    expect((await send(allow)).status).toBe(201);
    expect((await send(answer)).status).toBe(201);
    const polled = await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token } });
    expect(polled.body.replies).toHaveLength(2);
  });
});

describe('the PC rejects: the phone sees why', () => {
  it('rejected with a reason is visible on the phone, and the payload is wiped', async () => {
    const signed = await h.sign(phone, target());
    await send(signed);
    await h.sync(pc, { sessions: [s], waits: [stopWait], acks: [{ reply_id: signed.envelope.reply_id, result: 'rejected', reason: 'replayed' }] });
    const after = await status(signed.envelope.reply_id);
    expect(after.body.reply).toMatchObject({ status: 'rejected', reason: 'replayed' });
    expect(await payloadStored(signed.envelope.reply_id)).toBe(false);
    // The queue shows it too, so nothing is hidden in a log only (T2).
    const queue = await h.call('GET', '/api/v1/me/queue', { as: { user } });
    expect(queue.body.replies[0]).toMatchObject({ reply_id: signed.envelope.reply_id, status: 'rejected', reason: 'replayed' });
  });

  it('a PC cannot settle a reply addressed to another PC', async () => {
    const other = await h.pairPc(user, 'Laptop');
    const signed = await h.sign(phone, target());
    await send(signed);
    await h.sync(other, { acks: [{ reply_id: signed.envelope.reply_id, result: 'rejected', reason: 'wrong_pc' }] });
    expect((await status(signed.envelope.reply_id)).body.reply.status).toBe('queued');
    // and it never sees it
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: other.token } })).body.replies).toEqual([]);
  });

  it('acks with unknown reasons or fields are refused', async () => {
    const bad = await h.sync(pc, { acks: [{ reply_id: uuid(), result: 'rejected', reason: 'because' } as never] });
    expect(bad.status).toBe(400);
    const bad2 = await h.sync(pc, { acks: [{ reply_id: uuid(), result: 'delivered', reason: 'replayed' }] });
    expect(bad2.status).toBe(400);
    const bad3 = await h.sync(pc, { acks: [{ reply_id: uuid(), result: 'delivered', run: 'calc.exe' } as never] });
    expect(bad3.status).toBe(400);
  });
});

describe('the server refuses before relaying', () => {
  it('a tampered signature (one changed byte) is refused and nothing is stored', async () => {
    const signed = await h.sign(phone, target());
    const tamperedText = { ...signed, envelope: { ...signed.envelope, payload: { text: 'yes, use the FIRST option' } } };
    const r1 = await send(tamperedText);
    expect(r1.status).toBe(422);
    expect(r1.body.errorCode).toBe('bad_signature');

    const sig = base64url.decode(signed.signature);
    sig[10] = sig[10]! ^ 1;
    const r2 = await send({ ...signed, signature: base64url.encode(sig) });
    expect(r2.status).toBe(422);
    expect(r2.body.errorCode).toBe('bad_signature');
    expect(await h.sql('select * from public.pending_replies')).toEqual([]);
  });

  it('a reply signed by a different key claiming to be this phone is refused', async () => {
    const impostor = await h.pairPhone(user, 'Impostor');
    const forged = await h.sign({ ...impostor, deviceId: phone.deviceId }, target());
    const r = await send(forged);
    expect(r.status).toBe(422);
    expect(r.body.errorCode).toBe('bad_signature');
  });

  it('an expired reply is refused at submission', async () => {
    const signed = await h.sign(phone, target(), { issuedAt: h.now() - 700, lifetime: 600 });
    const r = await send(signed);
    expect(r.status).toBe(422);
    expect(r.body.errorCode).toBe('expired');
  });

  it('a reply from the future or with too long a lifetime is refused', async () => {
    const future = await send(await h.sign(phone, target(), { issuedAt: h.now() + 120 }));
    expect(future.body.errorCode).toBe('not_yet_valid');
    const long = await send(await h.sign(phone, target(), { lifetime: 901 }));
    expect(long.body.errorCode).toBe('lifetime_too_long');
  });

  it('a second reply for the same wait is a 409 with a clear message; the first is untouched', async () => {
    const first = await h.sign(phone, target());
    expect((await send(first)).status).toBe(201);
    const second = await send(await h.sign(phone, target(), { payload: { text: 'actually, no' } }));
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ ok: false, errorCode: 'reply_already_queued' });
    expect(second.body.message).toMatch(/already on its way/);
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token } })).body.replies).toEqual([first]);
  });

  it('the same reply sent twice is a 409', async () => {
    const signed = await h.sign(phone, target());
    await send(signed);
    await h.sync(pc, { sessions: [s], waits: [stopWait], acks: [{ reply_id: signed.envelope.reply_id, result: 'rejected', reason: 'payload_invalid' }] });
    const again = await send(signed);
    expect(again.status).toBe(409);
    expect(again.body.errorCode).toBe('duplicate_reply');
  });

  it('a wait that closed: "this session moved on" (R2)', async () => {
    await h.sync(pc, { sessions: [{ ...s, status: 'WORKING' }], waits: [] });
    const r = await send(await h.sign(phone, target()));
    expect(r.status).toBe(409);
    expect(r.body.errorCode).toBe('session_moved_on');
    expect(r.body.message).toMatch(/moved on/);
  });

  it('a wait that does not exist, or belongs to another session, is a 404', async () => {
    const r1 = await send(await h.sign(phone, { ...target(), waitEventId: uuid() }));
    expect(r1.status).toBe(404);
    const r2 = await send(await h.sign(phone, { ...target(), sessionId: uuid() }));
    expect(r2.status).toBe(404);
    expect(r2.body.errorCode).toBe('no_such_wait');
  });

  it('a wait marked not answerable says "answer at your desk" (Q3)', async () => {
    const w2 = wait(s.session_id, { answerable: false });
    await h.sync(pc, { sessions: [s], waits: [w2] });
    const r = await send(await h.sign(phone, { ...target(), waitEventId: w2.wait_event_id }));
    expect(r.status).toBe(409);
    expect(r.body.errorCode).toBe('not_answerable');
  });

  it('an action that does not fit the wait is refused (allow on a stop)', async () => {
    const r = await send(await h.sign(phone, target(), { action: 'permission_allow', payload: {} }));
    expect(r.status).toBe(422);
    expect(r.body.errorCode).toBe('action_not_allowed_for_wait');
  });

  it('a reply for an unknown or revoked PC is refused', async () => {
    const r1 = await send(await h.sign(phone, { ...target(), pcId: uuid() }));
    expect(r1.status).toBe(404);
    await h.call('DELETE', `/api/v1/me/devices/${pc.pcId}`, { as: { user } });
    const r2 = await send(await h.sign(phone, target()));
    expect(r2.status).toBe(409);
    expect(r2.body.errorCode).toBe('pc_revoked');
  });

  it('a revoked phone cannot send, and what it already queued is rejected and wiped', async () => {
    const signed = await h.sign(phone, target());
    await send(signed);
    const revoke = await h.call('DELETE', `/api/v1/me/devices/${phone.deviceId}`, { as: { user } });
    expect(revoke.status).toBe(200);
    expect((await status(signed.envelope.reply_id)).body.reply).toMatchObject({ status: 'rejected', reason: 'revoked_device' });
    expect(await payloadStored(signed.envelope.reply_id)).toBe(false);
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token } })).body.replies).toEqual([]);
    const again = await send(await h.sign(phone, target()));
    expect(again.status).toBe(403);
    expect(again.body.errorCode).toBe('revoked_device');
    // and the PC learns about the revocation on its next sync (T3)
    const sync = await h.sync(pc, { sessions: [s], waits: [stopWait] });
    expect(sync.body.phones.find((p: { device_id: string }) => p.device_id === phone.deviceId)).toMatchObject({ revoked: true });
  });

  it('a NUL character or half an emoji is refused cleanly (the database could not store it)', async () => {
    for (const text of ['hello\u0000world', 'broken \uD83D emoji']) {
      const r = await send(await h.sign(phone, target(), { payload: { text } }));
      expect(r.status).toBe(422);
      expect(r.body.errorCode).toBe('payload_invalid');
    }
  });

  it('a malformed reply is a 400', async () => {
    const signed = await h.sign(phone, target());
    for (const bad of [
      {},
      { envelope: signed.envelope },
      { ...signed, extra: 1 },
      { envelope: { ...signed.envelope, v: 2 }, signature: signed.signature },
      { envelope: { ...signed.envelope, command: 'rm -rf /' }, signature: signed.signature },
      { envelope: signed.envelope, signature: 42 },
      { envelope: { ...signed.envelope, wait_digest: 'AB'.repeat(32) }, signature: signed.signature },
      { envelope: { ...signed.envelope, wait_digest: undefined }, signature: signed.signature },
    ]) {
      const r = await send(bad);
      expect(r.status).toBe(400);
      expect(r.body.ok).toBe(false);
    }
  });
});

describe('a reply is bound to what the phone was shown', () => {
  it('a reply signed over a different view of the wait is refused before it is stored', async () => {
    // The phone was shown other text than the PC uploaded (a server bug, or a server that lies).
    const other = await waitDigest({ ...stopWait, assistant_excerpt: 'Shall I delete the old backups?' });
    const signed = await h.sign(phone, target(), { waitDigest: other });
    const r = await send(signed);
    expect(r.status).toBe(409);
    expect(r.body.errorCode).toBe('display_mismatch');
    expect(await h.sql('select 1 from public.pending_replies where reply_id = $1', [signed.envelope.reply_id])).toEqual([]);
  });

  it('allow on a permission request that was cut or partly hidden is refused; deny and release are not', async () => {
    const ps = session({ status: 'PERMISSION' });
    const pw = wait(ps.session_id, { kind: 'permission', detail: { tool: 'Bash', summary: 'npm test' }, incomplete: true });
    await h.sync(pc, { sessions: [s, ps], waits: [stopWait, pw] });
    const to = { pcId: pc.pcId, sessionId: ps.session_id, waitEventId: pw.wait_event_id };
    const allow = await send(await h.sign(phone, to, { action: 'permission_allow', payload: {} }));
    expect(allow.status).toBe(422);
    expect(allow.body.errorCode).toBe('incomplete_request');
    const deny = await send(await h.sign(phone, to, { action: 'permission_deny', payload: { text: 'Review it at the desk.' } }));
    expect(deny.status).toBe(201);
  });
});

describe('lifetime of what the cloud holds (T5)', () => {
  it('a reply nobody collects expires after 15 minutes and its payload is wiped', async () => {
    const signed = await h.sign(phone, target(), { lifetime: 900 });
    await send(signed);
    h.advance(899);
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token } })).body.replies).toHaveLength(1);
    h.advance(2);
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token } })).body.replies).toEqual([]);
    expect((await status(signed.envelope.reply_id)).body.reply.status).toBe('expired');
    expect(await payloadStored(signed.envelope.reply_id)).toBe(false);
  });

  it('the queue expiry is the earlier of 15 minutes and the envelope expiry', async () => {
    const signed = await h.sign(phone, target(), { lifetime: 120 });
    const r = await send(signed);
    expect(r.body.reply.expires_at).toBe(signed.envelope.expires_at);
  });

  it('when the wait closes before the PC collects the reply, the reply is withdrawn and wiped', async () => {
    const signed = await h.sign(phone, target());
    await send(signed);
    await h.sync(pc, { sessions: [{ ...s, status: 'WORKING' }], waits: [] });
    expect((await status(signed.envelope.reply_id)).body.reply.status).toBe('withdrawn');
    expect(await payloadStored(signed.envelope.reply_id)).toBe(false);
  });

  it('a late "delivered" from the PC still wins over the server giving up', async () => {
    const signed = await h.sign(phone, target());
    await send(signed);
    await h.sync(pc, { sessions: [s], waits: [] }); // withdrawn
    await h.sync(pc, { sessions: [s], waits: [], acks: [{ reply_id: signed.envelope.reply_id, result: 'delivered' }] });
    expect((await status(signed.envelope.reply_id)).body.reply.status).toBe('delivered');
  });

  it('a wait\'s text is wiped the moment it closes', async () => {
    await h.sync(pc, { sessions: [s], waits: [] });
    const rows = await h.sql<{ assistant_excerpt: string; detail_json: string; closed: boolean }>(
      'select assistant_excerpt, detail_json, closed_at is not null as closed from public.waits where wait_event_id = $1',
      [stopWait.wait_event_id],
    );
    expect(rows[0]).toEqual({ assistant_excerpt: '', detail_json: '{}', closed: true });
  });

  it('maintenance wipes expired payloads for every owner, not only the one making requests', async () => {
    const signed = await h.sign(phone, target(), { lifetime: 900 });
    await send(signed);
    h.advance(901 + 300);
    await h.user('someone-else');
    await h.call('GET', '/api/v1/me/rules', { as: { user: 'someone-else' } }); // any successful request
    expect(await payloadStored(signed.envelope.reply_id)).toBe(false);
  });
});

describe('reply status lookups', () => {
  it('unknown or malformed ids are 404', async () => {
    expect((await status(uuid())).status).toBe(404);
    expect((await status('not-an-id')).status).toBe(404);
  });

  it('the server cannot produce a reply: it holds no private key and stores only what the phone signed', async () => {
    const signed = await h.sign(phone, target());
    await send(signed);
    const stored = (await h.sql<{ signed: SignedReply }>('select signed from public.pending_replies'))[0]!.signed;
    expect(canonicalJson(stored)).toBe(canonicalJson(signed));
    const keyMaterial = JSON.stringify(await h.sql('select public_key_jwk from public.devices where kind = $1', ['phone']));
    expect(keyMaterial).not.toMatch(/"d"/); // no private component anywhere
  });
});

describe('a reply the PC is holding for a working session', () => {
  const working = () => h.sync(pc, { sessions: [{ ...s, status: 'WORKING' }], waits: [stopWait] });

  it('stays queued past its expiry while the session works, then expires once it stopped', async () => {
    await working();
    const signed = await h.sign(phone, target());
    expect((await send(signed)).status).toBe(201);
    h.advance(1200);
    expect((await status(signed.envelope.reply_id)).body.reply.status).toBe('queued');
    await h.sync(pc, { sessions: [{ ...s, status: 'IDLE' }], waits: [stopWait] });
    expect((await status(signed.envelope.reply_id)).body.reply.status).toBe('expired');
  });

  it('a newer reply replaces the held one', async () => {
    await working();
    const first = await h.sign(phone, target());
    const second = await h.sign(phone, target());
    expect((await send(first)).status).toBe(201);
    expect((await send(second)).status).toBe(201);
    expect((await status(first.envelope.reply_id)).body.reply.status).toBe('withdrawn');
    expect((await status(second.envelope.reply_id)).body.reply.status).toBe('queued');
  });
});

describe('every refusal a PC can report', () => {
  for (const reason of ['display_mismatch', 'incomplete_request'] as const) {
    it(`accepts "${reason}" and keeps the sync working`, async () => {
      const signed = await h.sign(phone, target());
      expect((await send(signed)).status).toBe(201);
      const r = await h.sync(pc, { sessions: [s], waits: [stopWait], acks: [{ reply_id: signed.envelope.reply_id, result: 'rejected', reason }] });
      expect(r.status, r.text).toBe(200);
      expect((await status(signed.envelope.reply_id)).body.reply).toMatchObject({ status: 'rejected', reason });
    });
  }
});
