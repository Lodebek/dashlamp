/**
 * Reading a session's conversation from a phone, through the real API with real keys: a phone gives
 * a reading key (signed by its signing key), a person asks for a session's conversation, the PC
 * answers with a page sealed for the person's devices, and the phone opens it. The server holds
 * only sealed text; the tests prove it never sees the words, that nobody else's account can reach
 * the pages, and that old pages and requests go away.
 */
import {
  CONVERSATION_PAGE_KEEP_SECONDS,
  CONVERSATION_REQUEST_SECONDS,
  conversationContext,
  conversationPage,
  exportReadingJwk,
  generateReadingKeyPair,
  generateSigningKeyPair,
  MAX_CONVERSATION_PAGES_PER_SESSION,
  MAX_CONVERSATION_REQUESTS_PER_SYNC,
  openSealed,
  readingKeyStatementText,
  sealFor,
  signCanonical,
  uuid,
  type ConversationTurn,
  type PublicKeyJwk,
  type Sealed,
} from '@dashlamp/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { harness, session, type Harness, type Pc, type Phone } from './helpers.js';

const MARKER = 'PLAINTEXT-MARKER-the-server-must-never-see-this';

interface Reader {
  user: string;
  pc: Pc;
  phone: Phone;
  reading: CryptoKeyPair;
  readingJwk: PublicKeyJwk;
  sessionId: string;
}

let h: Harness;
beforeEach(async () => {
  h = await harness();
});

interface KeyOptions {
  deviceId?: string;
  issuedAt?: number;
  signWith?: CryptoKey;
  statementDeviceId?: string;
  as?: string;
  extra?: Record<string, unknown>;
}

async function putKey(user: string, phone: Phone, jwk: PublicKeyJwk, o: KeyOptions = {}) {
  const issuedAt = o.issuedAt ?? h.now();
  const signature = await signCanonical(
    readingKeyStatementText({ device_id: o.statementDeviceId ?? phone.deviceId, reading_key_jwk: jwk, issued_at: issuedAt }),
    o.signWith ?? phone.keys.privateKey,
  );
  return h.call('PUT', `/api/v1/me/devices/${o.deviceId ?? phone.deviceId}/reading-key`, {
    as: { user: o.as ?? user },
    body: { reading_key_jwk: jwk, issued_at: issuedAt, signature, ...o.extra },
  });
}

/** A person with one PC running one session and a phone that has given its reading key. */
async function reader(name: string, withKey = true): Promise<Reader> {
  const user = await h.user(name);
  const pc = await h.pairPc(user, `${name}'s PC`);
  const phone = await h.pairPhone(user, `${name}'s phone`);
  const s = session({ project_slug: `${name}-project` });
  expect((await h.sync(pc, { sessions: [s] })).status).toBe(200);
  const reading = await generateReadingKeyPair();
  const readingJwk = await exportReadingJwk(reading.publicKey);
  if (withKey) expect((await putKey(user, phone, readingJwk)).status).toBe(200);
  return { user, pc, phone, reading, readingJwk, sessionId: s.session_id };
}

const turns = (text = MARKER): ConversationTurn[] => [
  { who: 'you', text: 'Please fix the build', at: 1 },
  { who: 'agent', text, at: 2, did: ['Ran a command: build the app'] },
];

/** What a PC would upload: a page of `list` sealed for `to` (default: the reader's phone). */
async function sealedPage(r: Reader, list = turns(), opts: { first?: number; total?: number; to?: Array<{ device_id: string; reading_key_jwk: PublicKeyJwk }> } = {}) {
  const page = conversationPage(list);
  const first = opts.first ?? page.first;
  const total = opts.total ?? page.total;
  const context = conversationContext({ session_id: r.sessionId, pc_device_id: r.pc.pcId, first, total });
  const sealed = await sealFor(opts.to ?? [{ device_id: r.phone.deviceId, reading_key_jwk: r.readingJwk }], JSON.stringify({ ...page, first, total }), context);
  return { session_id: r.sessionId, first, total, sealed };
}

const upload = (pc: Pc, page: unknown, extra: Record<string, unknown> = {}) =>
  h.call('POST', '/api/v1/pc/conversation', { as: { token: pc.token }, body: { page, ...extra } });
const ask = (user: string, sessionId: string, before: number | null = null) =>
  h.call('POST', `/api/v1/me/sessions/${sessionId}/conversation`, { as: { user }, body: { before } });
const read = (user: string, sessionId: string) => h.call('GET', `/api/v1/me/sessions/${sessionId}/conversation`, { as: { user } });
const mark = async (user: string) => Number((await h.sql<{ mark: string }>('select mark from public.account_marks where owner_id = $1', [user]))[0]?.mark ?? 0);

describe('a phone gives its reading key', () => {
  it('is accepted with a valid statement, stored, and can be replaced', async () => {
    const r = await reader('dana', false);
    const res = await putKey(r.user, r.phone, r.readingJwk);
    expect(res.status).toBe(200);
    expect(res.body.device_id).toBe(r.phone.deviceId);
    expect(res.body.reading_key.reading_key_jwk).toEqual(r.readingJwk);
    expect(res.body.reading_key.issued_at).toBe(h.now());
    const stored = await h.sql<{ reading_key_jwk: PublicKeyJwk; reading_key_sig: string }>(
      'select reading_key_jwk, reading_key_sig from public.devices where id = $1',
      [r.phone.deviceId],
    );
    expect(stored[0]!.reading_key_jwk).toEqual(r.readingJwk);
    expect(stored[0]!.reading_key_sig).toBe(res.body.reading_key.signature);

    const next = await exportReadingJwk((await generateReadingKeyPair()).publicKey);
    expect((await putKey(r.user, r.phone, next)).status).toBe(200);
    const again = await h.sql<{ reading_key_jwk: PublicKeyJwk }>('select reading_key_jwk from public.devices where id = $1', [r.phone.deviceId]);
    expect(again[0]!.reading_key_jwk).toEqual(next);
  });

  it('is refused for a signature by another signing key, and nothing is stored', async () => {
    const r = await reader('dana', false);
    const other = await generateSigningKeyPair();
    const res = await putKey(r.user, r.phone, r.readingJwk, { signWith: other.privateKey });
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe('bad_signature');
    expect(await h.sql('select 1 from public.devices where id = $1 and reading_key_jwk is not null', [r.phone.deviceId])).toEqual([]);
  });

  it('is refused for a statement about another device id', async () => {
    const r = await reader('dana', false);
    const res = await putKey(r.user, r.phone, r.readingJwk, { statementDeviceId: uuid() });
    expect(res.status).toBe(422);
    expect(res.body.errorCode).toBe('bad_signature');
  });

  it('is refused for a statement signed for a different key than the one sent', async () => {
    const r = await reader('dana', false);
    const other = await exportReadingJwk((await generateReadingKeyPair()).publicKey);
    const signature = await signCanonical(
      readingKeyStatementText({ device_id: r.phone.deviceId, reading_key_jwk: other, issued_at: h.now() }),
      r.phone.keys.privateKey,
    );
    const res = await h.call('PUT', `/api/v1/me/devices/${r.phone.deviceId}/reading-key`, {
      as: { user: r.user },
      body: { reading_key_jwk: r.readingJwk, issued_at: h.now(), signature },
    });
    expect(res.status).toBe(422);
  });

  it('is refused when the statement is too old or too far ahead', async () => {
    const r = await reader('dana', false);
    for (const skew of [-301, 301]) {
      const res = await putKey(r.user, r.phone, r.readingJwk, { issuedAt: h.now() + skew });
      expect(res.status).toBe(422);
      expect(res.body.errorCode).toBe('clock_skew');
    }
    expect((await putKey(r.user, r.phone, r.readingJwk, { issuedAt: h.now() - 299 })).status).toBe(200);
  });

  it('is refused for a revoked device', async () => {
    const r = await reader('dana', false);
    expect((await h.call('DELETE', `/api/v1/me/devices/${r.phone.deviceId}`, { as: { user: r.user } })).status).toBe(200);
    const res = await putKey(r.user, r.phone, r.readingJwk);
    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe('revoked_device');
  });

  it('is refused for another account\'s device, and for a PC or an unknown id', async () => {
    const a = await reader('alice', false);
    const b = await reader('bob', false);
    const res = await putKey(b.user, a.phone, a.readingJwk, { as: b.user });
    expect(res.status).toBe(404);
    expect(await h.sql('select 1 from public.devices where id = $1 and reading_key_jwk is not null', [a.phone.deviceId])).toEqual([]);
    expect((await putKey(a.user, a.phone, a.readingJwk, { deviceId: a.pc.pcId })).status).toBe(404);
    expect((await putKey(a.user, a.phone, a.readingJwk, { deviceId: uuid() })).status).toBe(404);
    expect((await putKey(a.user, a.phone, a.readingJwk, { deviceId: 'not-an-id' })).status).toBe(404);
  });

  it('needs a sign-in, and a signed-in session alone is not enough', async () => {
    const r = await reader('dana', false);
    const noAuth = await h.call('PUT', `/api/v1/me/devices/${r.phone.deviceId}/reading-key`, {
      body: { reading_key_jwk: r.readingJwk, issued_at: h.now(), signature: 'x'.repeat(86) },
    });
    expect(noAuth.status).toBe(401);
    const unsigned = await h.call('PUT', `/api/v1/me/devices/${r.phone.deviceId}/reading-key`, {
      as: { user: r.user },
      body: { reading_key_jwk: r.readingJwk, issued_at: h.now(), signature: 'x'.repeat(86) },
    });
    expect(unsigned.status).toBe(422);
    const pcToken = await h.call('PUT', `/api/v1/me/devices/${r.phone.deviceId}/reading-key`, {
      as: { token: r.pc.token },
      body: { reading_key_jwk: r.readingJwk, issued_at: h.now(), signature: 'x'.repeat(86) },
    });
    expect(pcToken.status).toBe(401);
  });

  it('refuses a malformed body: extra members, a private key, a key not on the curve', async () => {
    const r = await reader('dana', false);
    expect((await putKey(r.user, r.phone, r.readingJwk, { extra: { device_id: r.phone.deviceId } })).status).toBe(400);
    const withPrivate = { ...r.readingJwk, d: 'AAAA' } as unknown as PublicKeyJwk;
    expect((await putKey(r.user, r.phone, withPrivate)).status).toBe(400);
    const offCurve = { ...r.readingJwk, y: r.readingJwk.x };
    expect((await putKey(r.user, r.phone, offCurve)).status).toBe(400);
    expect((await h.call('PUT', `/api/v1/me/devices/${r.phone.deviceId}/reading-key`, { as: { user: r.user }, body: {} })).status).toBe(400);
  });
});

describe('who is told about the reading key', () => {
  it('the PC\'s sync lists the phone with its reading key, and the queue does too', async () => {
    const r = await reader('dana');
    const sync = await h.sync(r.pc);
    const phone = sync.body.phones.find((p: { device_id: string }) => p.device_id === r.phone.deviceId);
    expect(phone.reading_key.reading_key_jwk).toEqual(r.readingJwk);
    expect(typeof phone.reading_key.signature).toBe('string');
    expect(phone.reading_key.issued_at).toBe(h.now());
    const queue = await h.call('GET', '/api/v1/me/queue', { as: { user: r.user } });
    expect(queue.body.phones[0].reading_key).toEqual(phone.reading_key);
  });

  it('a phone with no reading key is listed without the member', async () => {
    const r = await reader('dana', false);
    const sync = await h.sync(r.pc);
    expect('reading_key' in sync.body.phones[0]).toBe(false);
  });

  it('a revoked phone is still listed, without its reading key', async () => {
    const r = await reader('dana');
    await h.call('DELETE', `/api/v1/me/devices/${r.phone.deviceId}`, { as: { user: r.user } });
    const sync = await h.sync(r.pc);
    expect(sync.body.phones[0].revoked).toBe(true);
    expect('reading_key' in sync.body.phones[0]).toBe(false);
    const queue = await h.call('GET', '/api/v1/me/queue', { as: { user: r.user } });
    expect('reading_key' in queue.body.phones[0]).toBe(false);
  });

  it('a new reading key raises the account\'s change counter', async () => {
    const r = await reader('dana', false);
    const before = await mark(r.user);
    await putKey(r.user, r.phone, r.readingJwk);
    expect(await mark(r.user)).toBeGreaterThan(before);
  });
});

describe('requests', () => {
  it('a request appears for the session\'s PC only, and goes when the PC uploads', async () => {
    const r = await reader('dana');
    const otherPc = await h.pairPc(r.user, 'Laptop');
    const other = await reader('erin');
    await h.sync(otherPc, { sessions: [session()] });

    const asked = await ask(r.user, r.sessionId, 7);
    expect(asked.status).toBe(200);
    expect(asked.body).toMatchObject({ requested_at: h.now(), pc_device_id: r.pc.pcId });

    const mine = await h.sync(r.pc, { sessions: [{ ...session(), session_id: r.sessionId }] });
    expect(mine.body.conversation_requests).toEqual([{ session_id: r.sessionId, before: 7, requested_at: h.now(), seq: asked.body.request }]);
    expect((await h.sync(otherPc)).body.conversation_requests).toEqual([]);
    expect((await h.sync(other.pc)).body.conversation_requests).toEqual([]);

    expect((await upload(r.pc, await sealedPage(r))).status).toBe(200);
    expect((await h.sync(r.pc, { sessions: [{ ...session(), session_id: r.sessionId }] })).body.conversation_requests).toEqual([]);
  });

  it('a request for the newest page has before null; a new request replaces the old one', async () => {
    const r = await reader('dana');
    await ask(r.user, r.sessionId, 4);
    h.advance(5);
    await ask(r.user, r.sessionId, null);
    const rows = await h.sql('select 1 from public.conversation_requests where owner_id = $1', [r.user]);
    expect(rows).toHaveLength(1);
    const sync = await h.sync(r.pc, { sessions: [{ ...session(), session_id: r.sessionId }] });
    expect(sync.body.conversation_requests).toEqual([{ session_id: r.sessionId, before: null, requested_at: h.now(), seq: expect.any(Number) }]);
  });

  it('a page made for an earlier request leaves a later one waiting, and says which it answers', async () => {
    const r = await reader('dana');
    const list = async () => (await h.sync(r.pc, { sessions: [{ ...session(), session_id: r.sessionId }] })).body.conversation_requests;
    const first = (await ask(r.user, r.sessionId)).body.request as number;
    const second = (await ask(r.user, r.sessionId)).body.request as number;
    expect(second).toBeGreaterThan(first);

    // The PC was still answering the first when the second came, in the same second.
    expect((await upload(r.pc, { ...(await sealedPage(r)), answers: first })).status).toBe(200);
    expect((await read(r.user, r.sessionId)).body.pages[0].answers).toBe(first);
    expect(await list()).toHaveLength(1);

    expect((await upload(r.pc, { ...(await sealedPage(r)), answers: second })).status).toBe(200);
    expect((await read(r.user, r.sessionId)).body.pages[0].answers).toBe(second);
    expect(await list()).toEqual([]);

    // A PC program from before sends no number.
    await ask(r.user, r.sessionId);
    expect((await upload(r.pc, await sealedPage(r))).status).toBe(200);
    expect((await read(r.user, r.sessionId)).body.pages[0]).not.toHaveProperty('answers');
    expect(await list()).toEqual([]);
  });

  it('a request nobody answered stops being listed after two minutes', async () => {
    const r = await reader('dana');
    await ask(r.user, r.sessionId);
    h.advance(CONVERSATION_REQUEST_SECONDS - 1);
    expect((await h.sync(r.pc, { sessions: [{ ...session(), session_id: r.sessionId }] })).body.conversation_requests).toHaveLength(1);
    h.advance(2);
    expect((await h.sync(r.pc, { sessions: [{ ...session(), session_id: r.sessionId }] })).body.conversation_requests).toEqual([]);
    expect((await read(r.user, r.sessionId)).body.pending).toBe(false);
  });

  it('at most the allowed number are listed in one sync, oldest first', async () => {
    const user = await h.user('dana');
    const pc = await h.pairPc(user);
    const list = Array.from({ length: MAX_CONVERSATION_REQUESTS_PER_SYNC + 3 }, () => session());
    await h.sync(pc, { sessions: list });
    for (const s of list) {
      expect((await ask(user, s.session_id)).status).toBe(200);
      h.advance(1);
    }
    const sync = await h.sync(pc, { sessions: list });
    expect(sync.body.conversation_requests.map((q: { session_id: string }) => q.session_id)).toEqual(
      list.slice(0, MAX_CONVERSATION_REQUESTS_PER_SYNC).map((s) => s.session_id),
    );
  });

  it('a request survives the sync that lists its session again (no cascade from sessions)', async () => {
    const r = await reader('dana');
    await ask(r.user, r.sessionId);
    await upload(r.pc, await sealedPage(r));
    await ask(r.user, r.sessionId);
    for (let i = 0; i < 3; i++) await h.sync(r.pc, { sessions: [{ ...session(), session_id: r.sessionId }] });
    expect(await h.sql('select 1 from public.conversation_requests where owner_id = $1', [r.user])).toHaveLength(1);
    expect(await h.sql('select 1 from public.conversation_pages where owner_id = $1', [r.user])).toHaveLength(1);
  });

  it('refuses a malformed body and an unknown or malformed session', async () => {
    const r = await reader('dana');
    const url = `/api/v1/me/sessions/${r.sessionId}/conversation`;
    for (const body of [{}, { before: -1 }, { before: 1_000_001 }, { before: 1.5 }, { before: '3' }, { before: 3, extra: 1 }]) {
      expect((await h.call('POST', url, { as: { user: r.user }, body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await ask(r.user, uuid())).status).toBe(404);
    expect((await ask(r.user, 'not-an-id')).status).toBe(404);
    expect((await ask(r.user, r.sessionId, 0)).status).toBe(200);
    expect((await ask(r.user, r.sessionId, 1_000_000)).status).toBe(200);
  });

  it('a request raises the account\'s change counter', async () => {
    const r = await reader('dana');
    const before = await mark(r.user);
    await ask(r.user, r.sessionId);
    const afterAsk = await mark(r.user);
    expect(afterAsk).toBeGreaterThan(before);
    await ask(r.user, r.sessionId, 3); // a second request for the same session is news too
    expect(await mark(r.user)).toBeGreaterThan(afterAsk);
  });
});

describe('the round trip', () => {
  it('request, upload sealed, read, open: the original text, and the server never holds it', async () => {
    const r = await reader('dana');
    expect((await ask(r.user, r.sessionId)).status).toBe(200);
    expect((await read(r.user, r.sessionId)).body).toMatchObject({ pc_device_id: r.pc.pcId, pages: [], pending: true });

    const page = await sealedPage(r);
    expect((await upload(r.pc, page)).body).toEqual({ ok: true, stored: true });

    const got = await read(r.user, r.sessionId);
    expect(got.status).toBe(200);
    expect(got.body.pending).toBe(false);
    expect(got.body.pc_device_id).toBe(r.pc.pcId);
    expect(got.body.pages).toHaveLength(1);
    const stored = got.body.pages[0] as { first: number; total: number; sealed: Sealed; uploaded_at: number };
    expect(stored).toMatchObject({ first: 0, total: 2, uploaded_at: h.now() });
    expect(stored.sealed).toEqual(page.sealed);

    const context = conversationContext({ session_id: r.sessionId, pc_device_id: r.pc.pcId, first: stored.first, total: stored.total });
    const opened = JSON.parse(await openSealed(stored.sealed, r.phone.deviceId, r.reading.privateKey, context));
    expect(opened.turns[1].text).toBe(MARKER);
    // The wrong context (another session's) does not open it.
    await expect(
      openSealed(stored.sealed, r.phone.deviceId, r.reading.privateKey, conversationContext({ session_id: uuid(), pc_device_id: r.pc.pcId, first: 0, total: 2 })),
    ).rejects.toThrow();

    const rows = await h.sql<{ row: string }>('select (c::text) as row from public.conversation_pages c');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.row).not.toContain(MARKER);
    expect(rows[0]!.row).not.toContain('Please fix the build');
  });

  it('pages come back first turn first, and only those uploaded in the last hour', async () => {
    const r = await reader('dana');
    const many: ConversationTurn[] = Array.from({ length: 6 }, (_, i) => ({ who: i % 2 ? 'agent' : 'you', text: `turn ${i}`, at: i }));
    await upload(r.pc, await sealedPage(r, many, { first: 3, total: 6 }));
    h.advance(10);
    await upload(r.pc, await sealedPage(r, many, { first: 0, total: 6 }));
    expect((await read(r.user, r.sessionId)).body.pages.map((p: { first: number }) => p.first)).toEqual([0, 3]);
    h.advance(CONVERSATION_PAGE_KEEP_SECONDS - 5); // the first upload is now older than an hour
    expect((await read(r.user, r.sessionId)).body.pages.map((p: { first: number }) => p.first)).toEqual([0]);
  });

  it('a page can be uploaded without a request, and uploading the same first turn replaces it', async () => {
    const r = await reader('dana');
    await upload(r.pc, await sealedPage(r));
    await upload(r.pc, await sealedPage(r, turns('second version')));
    expect(await h.sql('select 1 from public.conversation_pages where owner_id = $1', [r.user])).toHaveLength(1);
  });

  it('a session is read through the same API for a phone with no PC token or key of its own', async () => {
    const r = await reader('dana');
    await upload(r.pc, await sealedPage(r));
    expect((await h.call('GET', `/api/v1/me/sessions/${r.sessionId}/conversation`, { as: { token: r.pc.token } })).status).toBe(401);
    expect((await h.call('GET', `/api/v1/me/sessions/${r.sessionId}/conversation`)).status).toBe(401);
  });
});

describe('what the PC may upload', () => {
  it('refuses a session that belongs to another PC of the same account, or that does not exist', async () => {
    const r = await reader('dana');
    const laptop = await h.pairPc(r.user, 'Laptop');
    expect((await upload(laptop, await sealedPage(r))).status).toBe(404);
    expect((await upload(r.pc, { ...(await sealedPage(r)), session_id: uuid() })).status).toBe(404);
    expect(await h.sql('select 1 from public.conversation_pages')).toEqual([]);
  });

  it('refuses a malformed sealed object', async () => {
    const r = await reader('dana');
    const page = await sealedPage(r);
    const bad: unknown[] = [
      { ...page, sealed: { ...page.sealed, extra: 1 } },
      { ...page, sealed: { ...page.sealed, v: 2 } },
      { ...page, sealed: { ...page.sealed, ct: '!!!' } },
      { ...page, sealed: { ...page.sealed, to: [] } },
      { ...page, sealed: { ...page.sealed, ct: 'A'.repeat(200_001) } },
      { ...page, sealed: 'text' },
      { ...page, sealed: null },
    ];
    for (const b of bad) expect((await upload(r.pc, b)).status, JSON.stringify(b).slice(0, 60)).toBe(400);
    expect(await h.sql('select 1 from public.conversation_pages')).toEqual([]);
  });

  it('refuses a page sealed for a device that is not this account\'s live phone', async () => {
    const r = await reader('dana');
    const stranger = await reader('mallory');
    const strangerKey = { device_id: stranger.phone.deviceId, reading_key_jwk: stranger.readingJwk };
    const mine = { device_id: r.phone.deviceId, reading_key_jwk: r.readingJwk };
    // Only the stranger's phone, a made-up id, mine plus the stranger's, and the PC's own id.
    for (const to of [[strangerKey], [{ device_id: uuid(), reading_key_jwk: r.readingJwk }], [mine, strangerKey], [{ device_id: r.pc.pcId, reading_key_jwk: r.readingJwk }]]) {
      const res = await upload(r.pc, await sealedPage(r, turns(), { to }));
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('invalid_recipient');
    }
    await h.call('DELETE', `/api/v1/me/devices/${r.phone.deviceId}`, { as: { user: r.user } });
    expect((await upload(r.pc, await sealedPage(r))).status).toBe(400);
    expect(await h.sql('select 1 from public.conversation_pages')).toEqual([]);
  });

  it('refuses out-of-range or inconsistent first and total', async () => {
    const r = await reader('dana');
    const page = await sealedPage(r);
    const bad = [
      { ...page, first: -1 },
      { ...page, total: -1 },
      { ...page, first: 1_000_001, total: 1_000_001 },
      { ...page, total: 1_000_001 },
      { ...page, first: 5, total: 2 },
      { ...page, first: 0.5 },
      { ...page, first: '0' },
      { ...page, total: null },
    ];
    for (const b of bad) expect((await upload(r.pc, b)).status, JSON.stringify({ f: b.first, t: b.total })).toBe(400);
    expect((await upload(r.pc, { ...page, first: 0, total: 1_000_000 })).status).toBe(200);
  });

  it('refuses an unknown member in the body, in the page, or a missing page', async () => {
    const r = await reader('dana');
    const page = await sealedPage(r);
    expect((await upload(r.pc, page, { extra: true })).status).toBe(400);
    expect((await upload(r.pc, { ...page, pc_device_id: r.pc.pcId })).status).toBe(400);
    expect((await h.call('POST', '/api/v1/pc/conversation', { as: { token: r.pc.token }, body: {} })).status).toBe(400);
    expect((await upload(r.pc, 'page')).status).toBe(400);
    expect((await upload(r.pc, { ...page, session_id: 'nope' })).status).toBe(400);
  });

  it('needs a PC token', async () => {
    const r = await reader('dana');
    const page = await sealedPage(r);
    expect((await h.call('POST', '/api/v1/pc/conversation', { body: { page } })).status).toBe(401);
    expect((await h.call('POST', '/api/v1/pc/conversation', { as: { user: r.user }, body: { page } })).status).toBe(401);
    const mcp = await h.mcpToken(r.user);
    expect((await h.call('POST', '/api/v1/pc/conversation', { as: { token: mcp }, body: { page } })).status).toBe(403);
  });

  it('an upload raises the account\'s change counter', async () => {
    const r = await reader('dana');
    const before = await mark(r.user);
    await upload(r.pc, await sealedPage(r));
    expect(await mark(r.user)).toBeGreaterThan(before);
  });
});

describe('another account', () => {
  it('cannot ask for, read, or upload into someone else\'s session', async () => {
    const a = await reader('alice');
    const b = await reader('bob');
    await upload(a.pc, await sealedPage(a));
    const snapshot = JSON.stringify(await h.sql('select owner_id, session_id, first, sealed from public.conversation_pages order by 1, 2, 3'));

    expect((await ask(b.user, a.sessionId)).status).toBe(404);
    expect((await read(b.user, a.sessionId)).status).toBe(404);
    // Bob's PC, with Alice's session id, and a page sealed for Alice's phone.
    expect((await upload(b.pc, await sealedPage(a))).status).toBe(404);
    // Bob's PC, with his own session id, sealed for Alice's phone.
    expect((await upload(b.pc, await sealedPage(b, turns(), { to: [{ device_id: a.phone.deviceId, reading_key_jwk: a.readingJwk }] }))).status).toBe(400);

    expect(await h.sql('select 1 from public.conversation_requests')).toEqual([]);
    expect(JSON.stringify(await h.sql('select owner_id, session_id, first, sealed from public.conversation_pages order by 1, 2, 3'))).toBe(snapshot);
    expect((await h.sync(b.pc)).body.conversation_requests).toEqual([]);
  });

  it('cannot read the tables directly as a signed-in browser', async () => {
    const a = await reader('alice');
    await ask(a.user, a.sessionId);
    await upload(a.pc, await sealedPage(a));
    await ask(a.user, a.sessionId);
    class Rollback extends Error {}
    try {
      await h.db.pglite.transaction(async (tx) => {
        await tx.query('set local role authenticated');
        await tx.query("select set_config('request.jwt.claim.sub', 'alice', true)");
        for (const table of ['conversation_requests', 'conversation_pages']) {
          await tx.query('savepoint s');
          await expect(tx.query(`select * from public.${table}`)).rejects.toMatchObject({ code: '42501' });
          await tx.query('rollback to savepoint s');
        }
        throw new Rollback();
      });
    } catch (err) {
      if (!(err instanceof Rollback)) throw err;
    }
  });
});

describe('what is kept', () => {
  it('only the newest pages of a session are kept', async () => {
    const r = await reader('dana');
    const many: ConversationTurn[] = Array.from({ length: 12 }, (_, i) => ({ who: i % 2 ? 'agent' : 'you', text: `turn ${i}`, at: i }));
    const total = MAX_CONVERSATION_PAGES_PER_SESSION + 2;
    for (let i = 0; i < total; i++) {
      expect((await upload(r.pc, await sealedPage(r, many, { first: i, total: 12 }))).status).toBe(200);
      h.advance(1);
    }
    const rows = await h.sql<{ first: number }>('select first from public.conversation_pages where owner_id = $1 order by first', [r.user]);
    expect(rows.map((x) => x.first)).toEqual(Array.from({ length: MAX_CONVERSATION_PAGES_PER_SESSION }, (_, i) => i + total - MAX_CONVERSATION_PAGES_PER_SESSION));
    expect((await read(r.user, r.sessionId)).body.pages).toHaveLength(MAX_CONVERSATION_PAGES_PER_SESSION);
  });

  it('pages of one session never push out another session\'s', async () => {
    const r = await reader('dana');
    const second = session();
    await h.sync(r.pc, { sessions: [{ ...session(), session_id: r.sessionId }, second] });
    await upload(r.pc, await sealedPage(r));
    const other = { ...r, sessionId: second.session_id };
    for (let i = 0; i < MAX_CONVERSATION_PAGES_PER_SESSION + 1; i++) await upload(r.pc, await sealedPage(other, turns(), { first: i, total: 9 }));
    const rows = await h.sql('select 1 from public.conversation_pages where session_id = $1', [r.sessionId]);
    expect(rows).toHaveLength(1);
  });

  it('maintenance removes old pages and old requests for every account', async () => {
    const a = await reader('alice');
    const b = await reader('bob');
    await upload(a.pc, await sealedPage(a));
    await ask(b.user, b.sessionId);
    h.advance(CONVERSATION_PAGE_KEEP_SECONDS + 301);
    await h.user('someone-else');
    await h.call('GET', '/api/v1/me/rules', { as: { user: 'someone-else' } }); // any successful request
    expect(await h.sql('select 1 from public.conversation_pages')).toEqual([]);
    expect(await h.sql('select 1 from public.conversation_requests')).toEqual([]);
  });

  it('maintenance keeps fresh pages and requests, and removes those whose session is gone', async () => {
    const r = await reader('dana');
    await upload(r.pc, await sealedPage(r));
    h.advance(301);
    await ask(r.user, r.sessionId); // a fresh request; housekeeping runs right after it
    expect(await h.sql('select 1 from public.conversation_pages')).toHaveLength(1);
    expect(await h.sql('select 1 from public.conversation_requests')).toHaveLength(1);

    // The PC stops listing the session; once housekeeping runs, its page and request go.
    await h.sync(r.pc, { sessions: [] });
    expect(await h.sql('select 1 from public.conversation_pages')).toHaveLength(1); // survives the sync itself
    h.advance(301);
    await h.call('GET', '/api/v1/me/rules', { as: { user: r.user } });
    expect(await h.sql('select 1 from public.conversation_pages')).toEqual([]);
    expect(await h.sql('select 1 from public.conversation_requests')).toEqual([]);
  });

  it('removing the PC or the account removes its pages and requests', async () => {
    const a = await reader('alice');
    const b = await reader('bob');
    for (const r of [a, b]) {
      await upload(r.pc, await sealedPage(r));
      await ask(r.user, r.sessionId);
    }
    const { deleteDevUser } = await import('../src/data/platform.js');
    await deleteDevUser(h.db, 'alice');
    expect(await h.sql('select owner_id from public.conversation_pages')).toEqual([{ owner_id: 'bob' }]);
    expect(await h.sql('select owner_id from public.conversation_requests')).toEqual([{ owner_id: 'bob' }]);
    await h.sql('delete from public.devices where id = $1', [b.pc.pcId]);
    expect(await h.sql('select 1 from public.conversation_pages')).toEqual([]);
    expect(await h.sql('select 1 from public.conversation_requests')).toEqual([]);
  });
});

describe('the PC says no page is coming', () => {
  const tell = (pc: Pc, unavailable: unknown) => h.call('POST', '/api/v1/pc/conversation', { as: { token: pc.token }, body: { unavailable } });

  it('the request is no longer pending, and only that PC can say so', async () => {
    const r = await reader('dana');
    const other = await reader('erin');
    await ask(r.user, r.sessionId);
    expect((await read(r.user, r.sessionId)).body.pending).toBe(true);
    expect((await tell(other.pc, { session_id: r.sessionId })).status).toBe(200);
    expect((await read(r.user, r.sessionId)).body.pending).toBe(true);
    expect((await tell(r.pc, { session_id: r.sessionId })).status).toBe(200);
    const after = await read(r.user, r.sessionId);
    expect(after.body.pending).toBe(false);
    expect(after.body.pages).toEqual([]);
  });

  it('a later request than the one answered stays', async () => {
    const r = await reader('dana');
    const first = (await ask(r.user, r.sessionId)).body.request as number;
    await ask(r.user, r.sessionId);
    await tell(r.pc, { session_id: r.sessionId, answers: first });
    expect((await read(r.user, r.sessionId)).body.pending).toBe(true);
  });
});
