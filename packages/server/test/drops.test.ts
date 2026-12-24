/**
 * Adding files to a session, through the real API with real keys: the PC publishes its keys, a
 * device seals the files to them and uploads, the PC collects, answers, and the bytes are gone.
 * The server never holds a name or a byte it can read, another account reaches nothing, waiting
 * data is capped, and everything goes away after its time.
 */
import {
  DROP_MAX_FILE_BYTES,
  DROP_PURPOSE,
  dropChunkContext,
  dropMessageContext,
  dropPartBytes,
  exportReadingJwk,
  exportPublicJwk,
  FILE_KEEP_SECONDS,
  filePartsOf,
  generateReadingKeyPair,
  generateSigningKeyPair,
  openSealed,
  openSealedBytes,
  sealBytesFor,
  sealFor,
  signFileDrop,
  uuid,
  type FileDrop,
} from '@dashlamp/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { harness, session, type Harness, type Pc, type Phone } from './helpers.js';

const NAME = 'PLAINTEXT-NAME-the-server-must-never-see.txt';
const MARKER = 'PLAINTEXT-BYTES-the-server-must-never-see';
const NOTE = 'PLAINTEXT-NOTE-the-server-must-never-see';

let h: Harness;
beforeEach(async () => {
  h = await harness();
});

async function scene(name: string) {
  const user = await h.user(name);
  const pc: Pc = await h.pairPc(user, `${name}'s PC`);
  const phone: Phone = await h.pairPhone(user, `${name}'s phone`);
  const s = session({ project_slug: `${name}-project` });
  expect((await h.sync(pc, { sessions: [s] })).status).toBe(200);
  const opening = await generateReadingKeyPair();
  const keys = { signing_jwk: await exportPublicJwk((await generateSigningKeyPair()).publicKey), opening_jwk: await exportReadingJwk(opening.publicKey) };
  expect((await h.call('POST', '/api/v1/pc/keys', { as: { token: pc.token }, body: { keys } })).status).toBe(200);
  return { user, pc, phone, session: s, opening, keys, to: [{ device_id: pc.pcId, reading_key_jwk: keys.opening_jwk }] };
}
type Scene = Awaited<ReturnType<typeof scene>>;

const bytesOf = (size: number): Uint8Array => new Uint8Array(size).map((_, i) => MARKER.charCodeAt(i % MARKER.length));

async function prepare(r: Scene, sizes: number[] = [700_000, 0]) {
  const requestId = uuid();
  const at = { pc_device_id: r.pc.pcId, session_id: r.session.session_id, request_id: requestId };
  const files = sizes.map((size, i) => ({ name: i === 0 ? NAME : `f${i}.txt`, bytes: bytesOf(size) }));
  const drop: FileDrop = {
    purpose: DROP_PURPOSE,
    v: 1,
    request_id: requestId,
    device_id: r.phone.deviceId,
    pc_device_id: r.pc.pcId,
    session_id: r.session.session_id,
    note: NOTE,
    issued_at: h.now(),
    expires_at: h.now() + 900,
    files: files.map((f) => ({ name: f.name, size: f.bytes.length, sha256: '0'.repeat(64) })),
  };
  const sealed = await sealFor(r.to, JSON.stringify(await signFileDrop(drop, r.phone.keys.privateKey)), dropMessageContext(at));
  const chunks = [];
  for (const [i, f] of files.entries()) {
    const parts = filePartsOf(f.bytes.length);
    for (let part = 0; part < parts; part++) {
      chunks.push({ file: i, part, sealed: await sealBytesFor(r.to, dropPartBytes(f.bytes, part), dropChunkContext({ ...at, file: i, part, parts, size: f.bytes.length })) });
    }
  }
  const declare = { request_id: requestId, pc_device_id: r.pc.pcId, session_id: r.session.session_id, sizes, sealed };
  return { requestId, at, files, drop, declare, chunks };
}

const declare = (r: Scene, body: unknown, as = r.user) => h.call('POST', '/api/v1/me/drops', { as: { user: as }, body });
const chunk = (r: Scene, id: string, body: unknown, as = r.user) => h.call('POST', `/api/v1/me/drops/${id}/chunks`, { as: { user: as }, body });
const status = (r: Scene, id: string, as = r.user) => h.call('GET', `/api/v1/me/drops/${id}`, { as: { user: as } });
const asPc = (pc: Pc, method: string, path: string, body?: unknown) => h.call(method, `/api/v1/pc/drops/${path}`, { as: { token: pc.token }, ...(body ? { body } : {}) });
const stored = async () => (await h.sql<{ n: number }>('select count(*)::int as n from public.drop_chunks'))[0]!.n;

describe('adding files through the server', () => {
  it('carries a send to the PC, resumes it, and deletes the bytes when the PC has them', async () => {
    const r = await scene('ann');
    const p = await prepare(r);
    const made = await declare(r, p.declare);
    expect(made.body).toMatchObject({ status: 'uploading', have: [] });
    expect((await chunk(r, p.requestId, p.chunks[0])).body).toMatchObject({ status: 'uploading', have: [[0, 0]] });
    expect((await h.sync(r.pc, { sessions: [r.session] })).body.drop_requests).toBeUndefined();
    // A retry declares the same send again and learns what is already here.
    expect((await declare(r, p.declare)).body.have).toEqual([[0, 0]]);
    for (const c of p.chunks.slice(1)) expect((await chunk(r, p.requestId, c)).status).toBe(200);
    expect((await status(r, p.requestId)).body.status).toBe('ready');
    const sync = await h.sync(r.pc, { sessions: [r.session] });
    expect(sync.body.drop_requests).toEqual([{ request_id: p.requestId, session_id: r.session.session_id }]);

    const dump = JSON.stringify([await h.sql('select * from public.drop_requests'), await h.sql('select * from public.drop_chunks')]);
    for (const plain of [NAME, MARKER, NOTE, Buffer.from(MARKER).toString('base64url').slice(0, 30)]) expect(dump).not.toContain(plain);

    const got = await asPc(r.pc, 'GET', p.requestId);
    expect(got.body.chunks).toEqual([{ file: 0, part: 0 }, { file: 0, part: 1 }, { file: 1, part: 0 }]);
    expect(await openSealed(got.body.sealed, r.pc.pcId, r.opening.privateKey, dropMessageContext(p.at))).toContain(NAME);
    const one = await asPc(r.pc, 'GET', `${p.requestId}/chunks/0/1`);
    expect(await openSealedBytes(one.body.sealed, r.pc.pcId, r.opening.privateKey, dropChunkContext({ ...p.at, file: 0, part: 1, parts: 2, size: 700_000 }))).toEqual(dropPartBytes(p.files[0]!.bytes, 1));
    // Once the PC has taken it, the device cannot take it back.
    expect((await h.call('DELETE', `/api/v1/me/drops/${p.requestId}`, { as: { user: r.user } })).body.status).toBe('taken');

    expect((await asPc(r.pc, 'POST', `${p.requestId}/done`, { result: 'added' })).status).toBe(200);
    expect((await status(r, p.requestId)).body).toMatchObject({ status: 'added', reason: null, held: false, have: [] });
    expect(await stored()).toBe(0);
    expect((await h.sql('select sealed from public.drop_requests'))[0]).toEqual({ sealed: null });
    expect((await h.sync(r.pc, { sessions: [r.session] })).body.drop_requests).toBeUndefined();
  });

  it('takes a send back while the PC has not taken it', async () => {
    const r = await scene('ann');
    const p = await prepare(r, [10]);
    await declare(r, p.declare);
    await chunk(r, p.requestId, p.chunks[0]);
    expect((await h.call('DELETE', `/api/v1/me/drops/${p.requestId}`, { as: { user: r.user } })).body.status).toBe('withdrawn');
    expect(await stored()).toBe(0);
    expect((await asPc(r.pc, 'GET', p.requestId)).status).toBe(404);
    expect((await declare(r, p.declare)).body.status).toBe('uploading');
  });

  it('checks limits, sessions and shapes, and reaches nothing of another account', async () => {
    const r = await scene('ann');
    const bob = await scene('bob');
    const p = await prepare(r, [10]);
    const bad = async (body: unknown) => (await declare(r, body)).body.errorCode;
    expect(await bad({ ...p.declare, sizes: Array.from({ length: 21 }, () => 1) })).toBe('too_many_files');
    expect(await bad({ ...p.declare, sizes: [DROP_MAX_FILE_BYTES + 1] })).toBe('file_too_large');
    expect(await bad({ ...p.declare, sizes: [DROP_MAX_FILE_BYTES, DROP_MAX_FILE_BYTES, DROP_MAX_FILE_BYTES] })).toBe('too_much');
    expect(await bad({ ...p.declare, session_id: bob.session.session_id })).toBe('session_not_found');
    expect(await bad({ ...p.declare, sealed: (await prepare(bob, [1])).declare.sealed })).toBe('invalid_sealed');
    expect(await bad({ ...p.declare, path: 'C:\\x' })).toBeDefined();
    expect((await declare(r, p.declare)).status).toBe(200);
    expect((await chunk(r, p.requestId, { ...p.chunks[0], file: 1 })).status).toBe(400);
    const longer = (await prepare(r, [11])).chunks[0]!;
    expect((await chunk(r, p.requestId, { ...longer, file: 0 })).body.errorCode).toBe('invalid_sealed');
    expect((await chunk(r, p.requestId, p.chunks[0], bob.user)).status).toBe(404);
    expect((await status(r, p.requestId, bob.user)).status).toBe(404);
    expect((await asPc(bob.pc, 'GET', p.requestId)).status).toBe(404);
    expect((await asPc(bob.pc, 'POST', `${p.requestId}/done`, { result: 'added' })).status).toBe(404);
    expect((await asPc(r.pc, 'POST', `${p.requestId}/done`, { result: 'refused', reason: 'rm -rf' })).status).toBe(400);

    expect((await h.sync(r.pc, { sessions: [{ ...r.session, status: 'DONE' }] })).status).toBe(200);
    expect(await bad({ ...p.declare, request_id: uuid() })).toBe('session_closed');
  });

  it('keeps nothing longer than an hour, and counts it against the account while it waits', async () => {
    const r = await scene('ann');
    const sends = [];
    for (let i = 0; i < 3; i++) sends.push(await prepare(r, [10]));
    for (const p of sends) {
      await declare(r, p.declare);
      await chunk(r, p.requestId, p.chunks[0]);
    }
    expect(await stored()).toBe(3);
    await h.sql(`update public.drop_chunks set bytes = ${40 * 1024 * 1024}`);
    expect((await declare(r, (await prepare(r, [10])).declare)).body.errorCode).toBe('too_much_waiting');
    h.advance(FILE_KEEP_SECONDS + 1);
    expect((await asPc(r.pc, 'GET', sends[0]!.requestId)).status).toBe(404);
    await h.sync(r.pc, { sessions: [r.session] });
    h.advance(600);
    await h.sync(r.pc, { sessions: [r.session] });
    expect(await stored()).toBe(0);
  });

  it('hands the PC keys, the signatures and nothing else back to devices', async () => {
    const r = await scene('ann');
    const queue = await h.call('GET', '/api/v1/me/queue', { as: { user: r.user } });
    expect(queue.body.pcs[0].keys).toEqual(r.keys);
    const sealed = await sealFor([{ device_id: r.phone.deviceId, reading_key_jwk: r.keys.opening_jwk }], 'page', 'ctx');
    const page = { session_id: r.session.session_id, first: 0, total: 1, sealed, signature: 'abc_DEF-123' };
    expect((await h.call('POST', '/api/v1/pc/conversation', { as: { token: r.pc.token }, body: { page } })).status).toBe(200);
    expect((await h.call('POST', '/api/v1/pc/made-list', { as: { token: r.pc.token }, body: { list: { session_id: r.session.session_id, sealed, signature: 'sig2' } } })).status).toBe(200);
    const read = await h.call('GET', `/api/v1/me/sessions/${r.session.session_id}/conversation`, { as: { user: r.user } });
    expect(read.body.pages[0].signature).toBe('abc_DEF-123');
    expect(read.body.files.signature).toBe('sig2');
    expect((await h.call('POST', '/api/v1/pc/keys', { as: { token: r.pc.token }, body: { keys: { signing_jwk: r.keys.signing_jwk } } })).status).toBe(400);
  });
});
