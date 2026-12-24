/** Relaying a request to start a session, and the sealed folder lists. The server decides nothing. */
import { canonicalJson, signCanonical, signStart, START_PURPOSE, uuid, type SignedStart, type StartEnvelope } from '@dashlamp/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { harness, tenant, type Harness, type Tenant } from './helpers.js';

let h: Harness;
let t: Tenant;
let other: Tenant;

beforeAll(async () => {
  h = await harness();
  t = await tenant(h, 'erin');
  other = await tenant(h, 'frank');
});

const envelope = (o: Partial<StartEnvelope> = {}): StartEnvelope => ({
  purpose: START_PURPOSE,
  v: 1,
  request_id: uuid(),
  device_id: t.phone.deviceId,
  pc_device_id: t.pc.pcId,
  folder_id: uuid(),
  text: 'Sketch the herb bed.',
  issued_at: h.now(),
  expires_at: h.now() + 300,
  ...o,
});

const signed = (o: Partial<StartEnvelope> = {}): Promise<SignedStart> => signStart(envelope(o), t.phone.keys.privateKey);
const post = (body: unknown, user = t.user) => h.call('POST', '/api/v1/me/starts', { as: { user }, body });
const get = (id: string, user = t.user) => h.call('GET', `/api/v1/me/starts/${id}`, { as: { user } });
const sync = async (extra: Record<string, unknown> = {}) => h.sync(t.pc, { sessions: [t.stopSession, t.permSession], waits: [t.stopWait, t.permWait], ...extra });
const storedSigned = async (id: string) => (await h.sql<{ signed: unknown }>('select signed from public.start_requests where request_id = $1', [id]))[0]!.signed;

describe('a start on its way to the PC', () => {
  it('is handed to its PC until answered, then keeps only how it ended', async () => {
    const s = await signed();
    const id = s.start.request_id;
    expect((await post(s)).status).toBe(201);
    expect((await get(id)).body.status).toBe('queued');
    expect((await sync()).body.start_requests).toEqual([s]);
    expect((await sync()).body.start_requests).toEqual([s]);
    expect((await get(id)).body.status).toBe('taken');
    // Once taken, it can no longer be taken back.
    expect((await h.call('DELETE', `/api/v1/me/starts/${id}`, { as: { user: t.user } })).body.status).toBe('taken');
    const session = uuid();
    const done = await sync({ start_acks: [{ request_id: id, result: 'started', session_id: session }] });
    expect(done.status).toBe(200);
    expect(done.body).not.toHaveProperty('start_requests');
    expect((await get(id)).body).toMatchObject({ status: 'started', session_id: session, reason: null });
    expect(await storedSigned(id)).toBeNull();
  });

  it('a refusal carries its reason', async () => {
    const s = await signed();
    await post(s);
    await sync({ start_acks: [{ request_id: s.start.request_id, result: 'refused', reason: 'open_limit' }] });
    expect((await get(s.start.request_id)).body).toMatchObject({ status: 'refused', reason: 'open_limit', session_id: null });
  });

  it('can be taken back while no PC has it, and is then never handed out', async () => {
    const s = await signed();
    await post(s);
    expect((await h.call('DELETE', `/api/v1/me/starts/${s.start.request_id}`, { as: { user: t.user } })).body.status).toBe('withdrawn');
    expect((await sync()).body).not.toHaveProperty('start_requests');
    expect(await storedSigned(s.start.request_id)).toBeNull();
  });

  it('expires and is not handed out late', async () => {
    const s = await signed();
    await post(s);
    h.advance(301);
    expect((await get(s.start.request_id)).body.status).toBe('expired');
    expect((await sync()).body).not.toHaveProperty('start_requests');
  });
});

describe('a PC that is sharing nothing from its desk', () => {
  it('collects and answers a start without saying anything about its sessions', async () => {
    const s = await signed();
    await sync();
    await post(s);
    const collect = (start_acks: unknown[]) => h.call('POST', '/api/v1/pc/starts', { as: { token: t.pc.token }, body: { start_acks } });
    const before = (await h.sql<{ n: number }>('select count(*)::int as n from public.sessions'))[0]!.n;
    const first = await collect([]);
    expect(first.status).toBe(200);
    expect(first.body.start_requests).toEqual([s]);
    expect(first.body.phones.length).toBeGreaterThan(0);
    const done = await collect([{ request_id: s.start.request_id, result: 'refused', reason: 'open_limit' }]);
    expect(done.body.start_requests).toEqual([]);
    expect((await get(s.start.request_id)).body).toMatchObject({ status: 'refused', reason: 'open_limit' });
    expect((await h.sql<{ n: number }>('select count(*)::int as n from public.sessions'))[0]!.n).toBe(before);
    expect((await h.call('POST', '/api/v1/pc/starts', { as: { user: t.user }, body: { start_acks: [] } })).status).toBe(401);
  });
});

describe('sessions started from a device, listed while the PC shares nothing else', () => {
  const collect = (body: Record<string, unknown>) => h.call('POST', '/api/v1/pc/starts', { as: { token: t.pc.token }, body: { start_acks: [], ...body } });
  const listed = async () => (await h.sql<{ session_id: string }>('select session_id from public.sessions where pc_device_id = $1', [t.pc.pcId])).map((r) => r.session_id).sort();
  const openWaits = async () => (await h.sql<{ wait_event_id: string }>('select wait_event_id from public.waits where pc_device_id = $1 and closed_at is null', [t.pc.pcId])).map((r) => r.wait_event_id).sort();

  it('adds or updates only those, removes and closes nothing else, and answers only about them', async () => {
    await sync();
    const mine = { ...t.stopSession, session_id: uuid(), title: 'Started from the phone' };
    const res = await collect({ sessions: [mine], waits: [], acks: [] });
    expect(res.status).toBe(200);
    expect(await listed()).toEqual([mine.session_id, t.permSession.session_id, t.stopSession.session_id].sort());
    expect(await openWaits()).toEqual([t.permWait.wait_event_id, t.stopWait.wait_event_id].sort());
    expect(res.body.replies).toEqual([]);
    expect(res.body.conversation_requests).toEqual([]);
    expect(res.body.file_requests).toEqual([]);
    // With no sessions the answer says nothing about any.
    expect((await collect({})).body).not.toHaveProperty('replies');
  });
});

describe('what is not accepted', () => {
  it('a forged, altered, stale, repeated or misaddressed start', async () => {
    const good = await signed();
    expect((await post({ ...good, start: { ...good.start, text: 'Other words.' } })).body.errorCode).toBe('bad_signature');
    expect((await post({ ...good, extra: 1 })).status).toBe(400);
    expect((await post({ start: { ...good.start, purpose: 'x' }, signature: good.signature })).status).toBe(400);
    expect((await post(await signed({ issued_at: h.now() - 900, expires_at: h.now() - 600 }))).body.errorCode).toBe('expired');
    expect((await post(await signed({ expires_at: h.now() + 3000 }))).body.errorCode).toBe('expired');
    expect((await post(await signed({ pc_device_id: other.pc.pcId }))).body.errorCode).toBe('pc_not_found');
    expect((await post(good, other.user)).body.errorCode).toBe('unknown_device');
    expect((await post(good)).status).toBe(201);
    expect((await post(good)).body.errorCode).toBe('duplicate_request');
    expect((await get(good.start.request_id, other.user)).status).toBe(404);
    await sync({ start_acks: [{ request_id: good.start.request_id, result: 'refused', reason: 'not_set_up' }] });
  });

  it('a signed reply posted as a start', async () => {
    const reply = await h.sign(t.phone, { pcId: t.pc.pcId, sessionId: t.stopSession.session_id, waitEventId: t.stopWait.wait_event_id });
    expect((await post(reply)).status).toBe(400);
    const signature = await signCanonical(canonicalJson(reply.envelope), t.phone.keys.privateKey);
    expect((await post({ start: reply.envelope, signature })).status).toBe(400);
  });

  it('an answer that is not one of the known ones', async () => {
    for (const ack of [{ request_id: uuid(), result: 'started' }, { request_id: uuid(), result: 'refused', reason: 'because' }, { request_id: uuid(), result: 'refused', reason: 'open_limit', session_id: uuid() }, { request_id: uuid(), result: 'refused', reason: 'open_limit', note: 'x' }]) {
      expect((await sync({ start_acks: [ack] })).status).toBe(400);
    }
  });

  it('one PC cannot answer for another', async () => {
    const s = await signed();
    await post(s);
    await h.sync(other.pc, { start_acks: [{ request_id: s.start.request_id, result: 'refused', reason: 'open_limit' }] } as never);
    expect((await get(s.start.request_id)).body.status).toBe('queued');
  });
});

describe('the folder lists', () => {
  const sealedFor = (deviceId: string) => ({ v: 1, alg: 'ECDH-ES+A256GCM', ct: 'AAAAAAAAAAAAAAAAAAAAAAAA', iv: 'AAAAAAAAAAAAAAAA', to: [{ device_id: deviceId }] });

  it('only for this account, and only a person can read them back', async () => {
    const { validateSealedShape, sealFor, generateReadingKeyPair, exportReadingJwk } = await import('@dashlamp/core');
    const pair = await generateReadingKeyPair();
    const jwk = await exportReadingJwk(pair.publicKey);
    const sealed = await sealFor([{ device_id: t.phone.deviceId, reading_key_jwk: jwk }], '{"v":1,"folders":[]}', 'ctx');
    expect(validateSealedShape(sealed)).toBe(true);
    const put = (body: unknown) => h.call('POST', '/api/v1/pc/folders', { as: { token: t.pc.token }, body });
    expect((await put({ sealed: sealedFor(t.phone.deviceId) })).status).toBe(400);
    expect((await put({ sealed: await sealFor([{ device_id: other.phone.deviceId, reading_key_jwk: jwk }], 'x', 'ctx') })).body.errorCode).toBe('invalid_recipient');
    expect((await put({ sealed })).status).toBe(200);
    const list = (user: string) => h.call('GET', '/api/v1/me/folders', { as: { user } });
    expect((await list(t.user)).body.folders).toEqual([{ pc_device_id: t.pc.pcId, sealed }]);
    expect((await list(other.user)).body.folders).toEqual([]);
    expect((await h.call('POST', '/api/v1/me/folders', { as: { user: t.user }, body: {} })).status).toBe(405);
    expect((await put({ sealed: null })).status).toBe(200);
    expect((await list(t.user)).body.folders).toEqual([]);
  });
});
