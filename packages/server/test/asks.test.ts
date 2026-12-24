/** Relaying a request to end a session or show a PC's code. The server decides nothing. */
import { END_PURPOSE, SHOW_CODE_PURPOSE, signEnd, signShowCode, uuid } from '@dashlamp/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { harness, tenant, type Harness, type Tenant } from './helpers.js';

let h: Harness;
let t: Tenant;
let other: Tenant;

beforeAll(async () => {
  h = await harness();
  t = await tenant(h, 'gina');
  other = await tenant(h, 'hank');
});

const base = () => ({ v: 1 as const, request_id: uuid(), device_id: t.phone.deviceId, pc_device_id: t.pc.pcId, issued_at: h.now() });
const end = () => signEnd({ ...base(), purpose: END_PURPOSE, session_id: uuid(), expires_at: h.now() + 300 }, t.phone.keys.privateKey);
const code = () => signShowCode({ ...base(), purpose: SHOW_CODE_PURPOSE, expires_at: h.now() + 120 }, t.phone.keys.privateKey);
const post = (body: unknown, user = t.user) => h.call('POST', '/api/v1/me/asks', { as: { user }, body });
const get = (id: string, user = t.user) => h.call('GET', `/api/v1/me/asks/${id}`, { as: { user } });
const sync = async (extra: Record<string, unknown> = {}) => h.sync(t.pc, { sessions: [t.stopSession, t.permSession], waits: [t.stopWait, t.permWait], ...extra });

describe('asking a PC to end a session or show its code', () => {
  it('is handed to its PC until answered, then keeps only how it ended', async () => {
    for (const s of [await end(), await code()]) {
      const id = 'end' in s ? s.end.request_id : s.show_code.request_id;
      expect((await post(s)).status).toBe(201);
      expect((await post(s)).status).toBe(409);
      expect((await sync()).body.ask_requests).toEqual([s]);
      expect((await get(id)).body.status).toBe('taken');
      expect((await get(id, other.user)).status).toBe(404);
      const done = await sync({ ask_acks: [{ request_id: id, result: 'done' }] });
      expect(done.body).not.toHaveProperty('ask_requests');
      expect((await get(id)).body).toMatchObject({ status: 'done', reason: null });
      expect((await h.sql<{ signed: unknown }>('select signed from public.pc_asks where request_id = $1', [id]))[0]!.signed).toBeNull();
    }
  });

  it('a quiet PC collects and answers it too, and a refusal carries its reason', async () => {
    const s = await end();
    await post(s);
    const starts = (body: unknown) => h.call('POST', '/api/v1/pc/starts', { as: { token: t.pc.token }, body });
    expect((await starts({ start_acks: [] })).body.ask_requests).toEqual([s]);
    await starts({ start_acks: [], ask_acks: [{ request_id: s.end.request_id, result: 'refused', reason: 'not_ours' }] });
    expect((await get(s.end.request_id)).body).toMatchObject({ status: 'refused', reason: 'not_ours' });
    expect((await starts({ start_acks: [], ask_acks: [{ request_id: s.end.request_id, result: 'refused', reason: 'pid_4' }] })).status).toBe(400);
  });

  it('refuses a forged, foreign or out-of-date request', async () => {
    const s = await end();
    expect((await post({ end: { ...s.end, session_id: uuid() }, signature: s.signature })).status).toBe(403);
    expect((await post({ end: { ...s.end, pid: 1 }, signature: s.signature })).status).toBe(400);
    expect((await post({ show_code: s.end, signature: s.signature })).status).toBe(400);
    expect((await post(s, other.user)).status).toBe(403);
    h.advance(301);
    expect((await post(s)).status).toBe(422);
  });
});
