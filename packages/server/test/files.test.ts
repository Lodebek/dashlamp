/**
 * Opening a file a session made, through the real API with real keys: the PC uploads a sealed list,
 * a phone asks for one file by id, the PC sends sealed chunks, and the phone opens them. The server
 * never holds a name or a byte it can read, another account reaches nothing, waiting data is capped
 * per account, and everything goes away after its time.
 */
import {
  exportReadingJwk,
  FILE_CHUNK_BYTES,
  FILE_KEEP_SECONDS,
  FILE_REQUEST_SECONDS,
  fileChunkContext,
  filePartsOf,
  generateReadingKeyPair,
  MADE_MAX_FILE_BYTES,
  madeListContext,
  MAX_WAITING_FILE_BYTES,
  openSealed,
  openSealedBytes,
  readingKeyStatementText,
  sealBytesFor,
  sealFor,
  signCanonical,
  TOO_MUCH_WAITING,
  uuid,
  type MadeList,
  type Sealed,
} from '@dashlamp/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { harness, session, type Harness, type Pc, type Phone } from './helpers.js';

const NAME = 'PLAINTEXT-NAME-the-server-must-never-see.png';
const MARKER = 'PLAINTEXT-BYTES-the-server-must-never-see';

interface Reader {
  user: string;
  pc: Pc;
  phone: Phone;
  reading: CryptoKeyPair;
  to: Array<{ device_id: string; reading_key_jwk: Awaited<ReturnType<typeof exportReadingJwk>> }>;
  sessionId: string;
  fileId: string;
}

let h: Harness;
beforeEach(async () => {
  h = await harness();
});

async function reader(name: string): Promise<Reader> {
  const user = await h.user(name);
  const pc = await h.pairPc(user, `${name}'s PC`);
  const phone = await h.pairPhone(user, `${name}'s phone`);
  const s = session({ project_slug: `${name}-project` });
  expect((await h.sync(pc, { sessions: [s] })).status).toBe(200);
  const reading = await generateReadingKeyPair();
  const jwk = await exportReadingJwk(reading.publicKey);
  const issuedAt = h.now();
  const signature = await signCanonical(
    readingKeyStatementText({ device_id: phone.deviceId, reading_key_jwk: jwk, issued_at: issuedAt }),
    phone.keys.privateKey,
  );
  const put = await h.call('PUT', `/api/v1/me/devices/${phone.deviceId}/reading-key`, {
    as: { user },
    body: { reading_key_jwk: jwk, issued_at: issuedAt, signature },
  });
  expect(put.status).toBe(200);
  return { user, pc, phone, reading, to: [{ device_id: phone.deviceId, reading_key_jwk: jwk }], sessionId: s.session_id, fileId: uuid() };
}

const bytesOf = (size: number): Uint8Array => {
  const out = new Uint8Array(size);
  const mark = new TextEncoder().encode(MARKER);
  for (let i = 0; i < size; i++) out[i] = mark[i % mark.length]!;
  return out;
};

const base = (r: Reader) => `/api/v1/me/sessions/${r.sessionId}/files/${r.fileId}`;
const ask = (r: Reader, as = r.user) => h.call('POST', base(r), { as: { user: as }, body: {} });
const status = (r: Reader, as = r.user) => h.call('GET', base(r), { as: { user: as } });
const getChunk = (r: Reader, part: number, as = r.user) => h.call('GET', `${base(r)}/chunks/${part}`, { as: { user: as } });

async function chunkBody(r: Reader, bytes: Uint8Array, part: number, to = r.to) {
  const size = bytes.length;
  const parts = filePartsOf(size);
  const context = fileChunkContext({ session_id: r.sessionId, pc_device_id: r.pc.pcId, file_id: r.fileId, part, parts, size });
  const sealed = await sealBytesFor(to, bytes.subarray(part * FILE_CHUNK_BYTES, (part + 1) * FILE_CHUNK_BYTES), context);
  return { chunk: { session_id: r.sessionId, file_id: r.fileId, part, parts, size, sealed } };
}
const upload = (r: Reader, body: unknown, pc = r.pc) => h.call('POST', '/api/v1/pc/file-chunk', { as: { token: pc.token }, body });

const count = async (table: string): Promise<number> => (await h.sql<{ n: number }>(`select count(*)::int as n from public.${table}`))[0]!.n;

/** Waiting data planted directly, so the cap can be reached without sending 100 MB. */
const plant = (r: Reader, bytes: number) =>
  h.sql(
    `insert into public.file_chunks (owner_id, pc_device_id, session_id, file_id, part, parts, size, sealed, bytes, uploaded_at)
     values ($1, $2, $3, gen_random_uuid(), 0, 1, 1, '{"ct":"AAAA"}'::jsonb, $4, to_timestamp($5))`,
    [r.user, r.pc.pcId, r.sessionId, bytes, h.now()],
  );

async function sealedList(r: Reader, to = r.to): Promise<Sealed> {
  const list: MadeList = { v: 1, files: [{ id: r.fileId, name: NAME, size: 10, type: 'png', at: h.now() }], more: 0 };
  return sealFor(to, JSON.stringify(list), madeListContext({ session_id: r.sessionId, pc_device_id: r.pc.pcId }));
}
const uploadList = (r: Reader, sealed: Sealed, sessionId = r.sessionId) =>
  h.call('POST', '/api/v1/pc/made-list', { as: { token: r.pc.token }, body: { list: { session_id: sessionId, sealed } } });

describe('the list of made files', () => {
  it('reaches the phone sealed, with the conversation', async () => {
    const r = await reader('ann');
    expect((await uploadList(r, await sealedList(r))).status).toBe(200);
    const read = await h.call('GET', `/api/v1/me/sessions/${r.sessionId}/conversation`, { as: { user: r.user } });
    expect(read.status).toBe(200);
    expect(read.text).not.toContain(NAME);
    const context = madeListContext({ session_id: r.sessionId, pc_device_id: r.pc.pcId });
    const list = JSON.parse(await openSealed(read.body.files.sealed, r.phone.deviceId, r.reading.privateKey, context)) as MadeList;
    expect(list.files[0]!.name).toBe(NAME);
    expect(JSON.stringify(await h.sql('select * from public.made_lists'))).not.toContain('PLAINTEXT');
  });

  it('is refused for an unknown session, another account\'s device, or a plain list', async () => {
    const r = await reader('ann');
    const other = await reader('ben');
    expect((await uploadList(r, await sealedList(r), other.sessionId)).status).toBe(404);
    expect((await uploadList(r, await sealedList(r, other.to))).status).toBe(400);
    const plain = await h.call('POST', '/api/v1/pc/made-list', {
      as: { token: r.pc.token },
      body: { list: { session_id: r.sessionId, sealed: { files: [NAME] } } },
    });
    expect(plain.status).toBe(400);
    expect(await count('made_lists')).toBe(0);
  });
});

describe('opening a file', () => {
  it('asks the PC by id, takes sealed chunks and gives them back to the phone', async () => {
    const r = await reader('ann');
    const bytes = bytesOf(FILE_CHUNK_BYTES + 100);
    expect((await ask(r)).status).toBe(200);
    const synced = await h.sync(r.pc, { sessions: [session({ session_id: r.sessionId })] });
    expect(synced.body.file_requests).toEqual([{ session_id: r.sessionId, file_id: r.fileId, requested_at: h.now() }]);

    expect((await upload(r, await chunkBody(r, bytes, 0))).status).toBe(200);
    expect((await status(r)).body).toMatchObject({ parts: 2, have: 1, pending: true, refused: null });
    expect((await upload(r, await chunkBody(r, bytes, 1))).status).toBe(200);
    expect((await status(r)).body).toMatchObject({ parts: 2, size: bytes.length, have: 2, pending: false });
    expect(await count('file_requests')).toBe(0);

    const joined: Uint8Array[] = [];
    for (const part of [0, 1]) {
      const got = await getChunk(r, part);
      expect(got.status).toBe(200);
      const context = fileChunkContext({ session_id: r.sessionId, pc_device_id: r.pc.pcId, file_id: r.fileId, part, parts: 2, size: bytes.length });
      joined.push(await openSealedBytes(got.body.sealed, r.phone.deviceId, r.reading.privateKey, context));
    }
    expect(Buffer.concat(joined).equals(Buffer.from(bytes))).toBe(true);
    const stored = JSON.stringify(await h.sql('select * from public.file_chunks'));
    expect(stored).not.toContain('PLAINTEXT');
    expect(stored).not.toContain(Buffer.from(MARKER).toString('base64').slice(0, 24));
  });

  it('takes no chunk nobody asked for, none of the wrong size, and no path', async () => {
    const r = await reader('ann');
    const bytes = bytesOf(1000);
    expect((await upload(r, await chunkBody(r, bytes, 0))).status).toBe(404);
    expect((await ask(r)).status).toBe(200);
    const good = await chunkBody(r, bytes, 0);
    expect((await upload(r, { chunk: { ...good.chunk, size: 10 } })).status).toBe(400);
    expect((await upload(r, { chunk: { ...good.chunk, size: MADE_MAX_FILE_BYTES + 1 } })).status).toBe(400);
    expect((await upload(r, { chunk: { ...good.chunk, path: 'C:/x' } })).status).toBe(400);
    expect((await h.call('POST', base(r), { as: { user: r.user }, body: { path: 'C:/x' } })).status).toBe(400);
    expect((await h.call('POST', `/api/v1/me/sessions/${r.sessionId}/files/..%2Fsecret`, { as: { user: r.user }, body: {} })).status).toBe(404);
    expect(await count('file_chunks')).toBe(0);
  });

  it('keeps the usual body limit everywhere else', async () => {
    const r = await reader('ann');
    const big = 'A'.repeat(400_000);
    expect((await h.call('POST', '/api/v1/pc/made-list', { as: { token: r.pc.token }, body: { list: big } })).status).toBe(413);
    expect((await upload(r, { chunk: 'A'.repeat(1_100_000) })).status).toBe(413);
  });

  it('tells the phone when the PC no longer has the file', async () => {
    const r = await reader('ann');
    await ask(r);
    expect((await upload(r, { unavailable: { session_id: r.sessionId, file_id: r.fileId } })).status).toBe(200);
    expect((await status(r)).body).toMatchObject({ pending: false, refused: 'gone', have: 0 });
    expect((await h.sync(r.pc, { sessions: [session({ session_id: r.sessionId })] })).body.file_requests).toEqual([]);
  });

  it('is closed to another account, and to another account\'s PC', async () => {
    const r = await reader('ann');
    const other = await reader('ben');
    await ask(r);
    expect((await upload(r, await chunkBody(r, bytesOf(100), 0), other.pc)).status).toBe(404);
    await upload(r, await chunkBody(r, bytesOf(100), 0));
    expect((await ask(r, other.user)).status).toBe(404);
    expect((await status(r, other.user)).status).toBe(404);
    expect((await getChunk(r, 0, other.user)).status).toBe(404);
    expect((await getChunk(r, 0)).status).toBe(200);
  });
});

describe('the cap on waiting data', () => {
  it('refuses the chunk that would pass it, and tells the device in plain words', async () => {
    const r = await reader('ann');
    await ask(r);
    await plant(r, MAX_WAITING_FILE_BYTES - 100);
    const res = await upload(r, await chunkBody(r, bytesOf(1000), 0));
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ errorCode: 'too_much_waiting', message: TOO_MUCH_WAITING });
    expect((await status(r)).body).toMatchObject({ refused: 'too_much_waiting', pending: false, have: 0 });
    expect(await count('file_chunks')).toBe(1);
  });

  it('refuses a new request while at the cap, for that account only, until the hour is over', async () => {
    const r = await reader('ann');
    const other = await reader('ben');
    await plant(r, MAX_WAITING_FILE_BYTES);
    const res = await ask(r);
    expect(res.status).toBe(429);
    expect(res.body.message).toBe(TOO_MUCH_WAITING);
    expect((await ask(other)).status).toBe(200);
    h.advance(FILE_KEEP_SECONDS + 1);
    await h.sync(r.pc, { sessions: [session({ session_id: r.sessionId })] });
    expect((await ask(r)).status).toBe(200);
  });
});

describe('expiry', () => {
  it('removes lists, requests and chunks after their time', async () => {
    const r = await reader('ann');
    await uploadList(r, await sealedList(r));
    await ask(r);
    await upload(r, await chunkBody(r, bytesOf(100), 0));
    const unanswered = { ...r, fileId: uuid() };
    await ask(unanswered);
    expect([await count('made_lists'), await count('file_requests'), await count('file_chunks')]).toEqual([1, 1, 1]);

    // Housekeeping runs with ordinary requests, at most every five minutes.
    h.advance(Math.max(FILE_REQUEST_SECONDS + 1, 301));
    await h.sync(r.pc, { sessions: [session({ session_id: r.sessionId })] });
    expect([await count('made_lists'), await count('file_requests'), await count('file_chunks')]).toEqual([1, 0, 1]);

    h.advance(FILE_KEEP_SECONDS);
    expect((await getChunk(r, 0)).status).toBe(404);
    await h.sync(r.pc, { sessions: [session({ session_id: r.sessionId })] });
    expect([await count('made_lists'), await count('file_requests'), await count('file_chunks')]).toEqual([0, 0, 0]);
  });

  it('removes them when the PC stops listing the session', async () => {
    const r = await reader('ann');
    await uploadList(r, await sealedList(r));
    await ask(r);
    await upload(r, await chunkBody(r, bytesOf(100), 0));
    h.advance(301);
    await h.sync(r.pc, { sessions: [] });
    expect([await count('made_lists'), await count('file_chunks')]).toEqual([0, 0]);
  });
});
