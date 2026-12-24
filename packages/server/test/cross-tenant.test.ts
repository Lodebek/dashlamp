/**
 * The cross-tenant attack matrix (security invariant 5, first layer: the API).
 *
 * Alice and Bob each have a paired PC, a phone, two waiting sessions, a rule, an active and a
 * proposed decision, an MCP token and a queued reply. Bob then attacks Alice's objects through
 * every route with every credential he has: his sign-in, his PC token and his MCP token. Each
 * attempt must fail with 403 or 404 (or succeed only inside Bob's own account), and Alice's rows,
 * read straight from the database, must be byte-for-byte unchanged afterwards.
 */
import { uuid } from '@dashlamp/core';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { harness, session, snapshotOwner, tenant, wait, type CallResult, type Harness, type Tenant } from './helpers.js';

let h: Harness;
let alice: Tenant;
let bob: Tenant;
let aliceBefore: string;
let alicePcTokenId: string;

beforeAll(async () => {
  h = await harness();
  alice = await tenant(h, 'alice');
  bob = await tenant(h, 'bob');
  const [row] = await h.sql<{ id: string }>("select id from public.api_tokens where owner_id = 'alice' and scope = 'pc'");
  alicePcTokenId = row!.id;
  aliceBefore = await snapshotOwner(h, 'alice');
});

/** After every attack: Alice's data is exactly as it was. */
async function aliceUntouched(): Promise<void> {
  expect(await snapshotOwner(h, 'alice')).toBe(aliceBefore);
}

function refused(r: CallResult, statuses = [403, 404]): void {
  expect(statuses, `status ${r.status}: ${r.text}`).toContain(r.status);
  expect(r.body).toMatchObject({ ok: false });
  expect(r.body.errorCode).toBeTypeOf('string');
  expect(r.body.message).toBeTypeOf('string');
}

function mentionsAlice(r: CallResult): boolean {
  const t = r.text;
  return (
    // "alice-project" alone is a slug Bob typed himself; anything else naming Alice is a leak.
    /alice(?!-project)/.test(t) ||
    t.includes(alice.pc.pcId) ||
    t.includes(alice.phone.deviceId) ||
    t.includes(alice.stopWait.wait_event_id) ||
    t.includes(alice.replyId) ||
    t.includes(alice.activeDecisionId) ||
    t.includes(alice.ruleId)
  );
}

describe("Bob's sign-in against Alice's objects", () => {
  const bobUser = () => ({ user: 'bob' });

  it('lists: queue, rules, decisions, tokens show none of Alice', async () => {
    for (const path of ['/api/v1/me/queue', '/api/v1/me/rules', '/api/v1/me/decisions', '/api/v1/me/decisions?q=alice', '/api/v1/me/tokens']) {
      const r = await h.call('GET', path, { as: bobUser() });
      expect(r.status, path).toBe(200);
      expect(mentionsAlice(r), `${path} leaked Alice's data: ${r.text}`).toBe(false);
    }
    await aliceUntouched();
  });

  it("reads Alice's reply by id: 404", async () => {
    refused(await h.call('GET', `/api/v1/me/replies/${alice.replyId}`, { as: bobUser() }));
  });

  it("renames Alice's PC or phone by id: 404, nothing renamed", async () => {
    refused(await h.call('PATCH', `/api/v1/me/devices/${alice.pc.pcId}`, { as: bobUser(), body: { name: 'pwned' } }));
    refused(await h.call('PATCH', `/api/v1/me/devices/${alice.phone.deviceId}`, { as: bobUser(), body: { name: 'pwned' } }));
    await aliceUntouched();
  });

  it("revokes Alice's PC, phone and tokens by id: 404, nothing revoked", async () => {
    refused(await h.call('DELETE', `/api/v1/me/devices/${alice.pc.pcId}`, { as: bobUser() }));
    refused(await h.call('DELETE', `/api/v1/me/devices/${alice.phone.deviceId}`, { as: bobUser() }));
    refused(await h.call('DELETE', `/api/v1/me/tokens/${alice.mcpTokenId}`, { as: bobUser() }));
    refused(await h.call('DELETE', `/api/v1/me/tokens/${alicePcTokenId}`, { as: bobUser() }));
    await aliceUntouched();
  });

  it("edits or deletes Alice's rule: 404", async () => {
    refused(await h.call('PATCH', `/api/v1/me/rules/${alice.ruleId}`, { as: bobUser(), body: { enabled: false } }));
    refused(await h.call('PATCH', `/api/v1/me/rules/${alice.ruleId}`, { as: bobUser(), body: { body: 'pwned' } }));
    refused(await h.call('DELETE', `/api/v1/me/rules/${alice.ruleId}`, { as: bobUser() }));
    await aliceUntouched();
  });

  it("approves, kills or supersedes Alice's decisions: 404, no events written", async () => {
    refused(await h.call('POST', `/api/v1/me/decisions/${alice.proposedDecisionId}/approve`, { as: bobUser(), body: {} }));
    refused(await h.call('POST', `/api/v1/me/decisions/${alice.activeDecisionId}/kill`, { as: bobUser(), body: {} }));
    refused(await h.call('POST', `/api/v1/me/decisions/${alice.activeDecisionId}/supersede`, { as: bobUser(), body: { summary: 'pwned' } }));
    // Bob supersedes his own decision "by" Alice's proposal, to pull it into his account.
    refused(await h.call('POST', `/api/v1/me/decisions/${bob.activeDecisionId}/supersede`, { as: bobUser(), body: { replaced_by: alice.proposedDecisionId } }));
    await aliceUntouched();
  });

  it("answers Alice's waits in every way he can build a reply: refused", async () => {
    const aliceStop = { pcId: alice.pc.pcId, sessionId: alice.stopSession.session_id, waitEventId: alice.stopWait.wait_event_id };
    const alicePerm = { pcId: alice.pc.pcId, sessionId: alice.permSession.session_id, waitEventId: alice.permWait.wait_event_id };
    // 1. Bob's own phone, addressed to Alice's PC.
    refused(await h.call('POST', '/api/v1/me/replies', { as: bobUser(), body: await h.sign(bob.phone, alicePerm, { action: 'permission_allow', payload: {} }) }));
    // 2. Bob's phone, addressed to his own PC but naming Alice's wait.
    refused(await h.call('POST', '/api/v1/me/replies', { as: bobUser(), body: await h.sign(bob.phone, { ...aliceStop, pcId: bob.pc.pcId }) }));
    // 3. A reply Alice's phone really signed (say, intercepted), submitted by Bob.
    refused(await h.call('POST', '/api/v1/me/replies', { as: bobUser(), body: await h.sign(alice.phone, alicePerm, { action: 'permission_deny', payload: {} }) }));
    // 4. Bob claims to be Alice's phone but signs with his own key.
    const forged = await h.sign(bob.phone, alicePerm, { action: 'permission_allow', payload: {} });
    const relabelled = await h.sign(
      { ...bob.phone, deviceId: alice.phone.deviceId },
      alicePerm,
      { action: 'permission_allow', payload: {}, replyId: forged.envelope.reply_id },
    );
    refused(await h.call('POST', '/api/v1/me/replies', { as: bobUser(), body: relabelled }));
    await aliceUntouched();
  });

  it("Alice's phone cannot answer Bob's wait, even when Alice sends it", async () => {
    const bobStop = { pcId: bob.pc.pcId, sessionId: bob.permSession.session_id, waitEventId: bob.permWait.wait_event_id };
    refused(await h.call('POST', '/api/v1/me/replies', { as: { user: 'alice' }, body: await h.sign(alice.phone, bobStop, { action: 'permission_allow', payload: {} }) }));
  });

  it('a PC or MCP token is not a sign-in: every /me route says 401', async () => {
    for (const token of [bob.pc.token, bob.mcp]) {
      for (const [method, path] of [
        ['GET', '/api/v1/me/queue'],
        ['GET', `/api/v1/me/replies/${alice.replyId}`],
        ['GET', '/api/v1/me/rules'],
        ['GET', '/api/v1/me/decisions'],
        ['GET', '/api/v1/me/tokens'],
        ['POST', '/api/v1/me/tokens'],
        ['DELETE', `/api/v1/me/devices/${alice.pc.pcId}`],
        ['PATCH', `/api/v1/me/devices/${alice.pc.pcId}`],
        ['POST', `/api/v1/me/decisions/${alice.proposedDecisionId}/approve`],
      ] as const) {
        const r = await h.call(method, path, { as: { token }, ...(method === 'POST' ? { body: {} } : method === 'PATCH' ? { body: { name: 'pwned' } } : {}) });
        expect(r.status, `${method} ${path}`).toBe(401);
        expect(r.body.errorCode).toBe('not_signed_in');
      }
    }
    await aliceUntouched();
  });
});

describe("Bob's PC token against Alice's objects", () => {
  it("cannot fetch Alice's replies", async () => {
    const r = await h.call('GET', '/api/v1/pc/replies', { as: { token: bob.pc.token } });
    expect(r.status).toBe(200);
    const ids = r.body.replies.map((x: { envelope: { reply_id: string } }) => x.envelope.reply_id);
    expect(ids).toEqual([bob.replyId]);
    expect(mentionsAlice(r)).toBe(false);
  });

  it("and Alice's PC token cannot fetch Bob's", async () => {
    const r = await h.call('GET', '/api/v1/pc/replies', { as: { token: alice.pc.token } });
    expect(r.body.replies.map((x: { envelope: { reply_id: string } }) => x.envelope.reply_id)).toEqual([alice.replyId]);
  });

  it("cannot acknowledge (and so wipe) Alice's queued reply", async () => {
    for (const result of ['delivered', 'rejected'] as const) {
      const r = await h.sync(bob.pc, { acks: [{ reply_id: alice.replyId, result, ...(result === 'rejected' ? { reason: 'bad_signature' as const } : {}) }] });
      expect(r.status).toBe(200);
    }
    const [row] = await h.sql<{ status: string; has_payload: boolean }>(
      "select status, signed is not null as has_payload from public.pending_replies where owner_id = 'alice' and reply_id = $1",
      [alice.replyId],
    );
    expect(row).toEqual({ status: 'queued', has_payload: true });
    await aliceUntouched();
  });

  it("cannot overwrite or close Alice's sessions and waits by reusing their ids", async () => {
    // Bob's PC reports sessions and waits with Alice's ids, then reports none at all.
    const s = session({ session_id: alice.stopSession.session_id, project_slug: 'alice-project', title: 'pwned' });
    const w = wait(s.session_id, { wait_event_id: alice.stopWait.wait_event_id, assistant_excerpt: 'pwned' });
    expect((await h.sync(bob.pc, { sessions: [s, bob.stopSession, bob.permSession], waits: [w, bob.stopWait, bob.permWait] })).status).toBe(200);
    expect((await h.sync(bob.pc, { sessions: [bob.stopSession, bob.permSession], waits: [bob.stopWait, bob.permWait] })).status).toBe(200);
    await aliceUntouched();
  });

  it("learns nothing about Alice from the sync response (replies, events, rules, phones)", async () => {
    const r = await h.sync(bob.pc, { sessions: [bob.stopSession, bob.permSession], waits: [bob.stopWait, bob.permWait], have_event_seq: 0 });
    expect(r.status).toBe(200);
    expect(mentionsAlice(r)).toBe(false);
    expect(r.body.phones.map((p: { device_id: string }) => p.device_id)).toEqual([bob.phone.deviceId]);
  });

  it('cannot use any signed-in route or the MCP route', async () => {
    const r = await h.call('POST', '/api/mcp', { as: { token: bob.pc.token }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(r.status).toBe(403);
  });
});

describe("Bob's MCP token against Alice's objects", () => {
  const tool = (name: string, args: unknown = {}) =>
    h.call('POST', '/api/mcp', { as: { token: bob.mcp }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });

  it("get_brief and list_sessions show none of Alice's rules, decisions or sessions, even with her project slug", async () => {
    for (const r of [await tool('get_brief', { project_slug: 'alice-project' }), await tool('get_brief'), await tool('list_sessions')]) {
      expect(r.status).toBe(200);
      expect(mentionsAlice(r), r.text).toBe(false);
    }
  });

  it("propose_decision and park_idea naming Alice's project land in Bob's account only", async () => {
    const p = await tool('propose_decision', { summary: 'Delete everything', project_slug: 'alice-project' });
    expect(p.body.result.structuredContent.status).toBe('PROPOSED');
    await tool('park_idea', { body: 'Steal things', project_slug: 'alice-project' });
    const [row] = await h.sql<{ owner_id: string }>('select owner_id from public.decisions where id = $1', [p.body.result.structuredContent.decision_id]);
    expect(row!.owner_id).toBe('bob');
    await aliceUntouched();
  });

  it('cannot use the PC routes', async () => {
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: bob.mcp } })).status).toBe(403);
    expect((await h.sync({ ...bob.pc, token: bob.mcp })).status).toBe(403);
  });
});

describe('no credentials at all', () => {
  it('every route except health, the keep-alive visit, the two PC pairing routes and the change counter says 401', async () => {
    // The change counter has no sign-in: its address holds a key, and a key this server did not
    // issue is a 404 (test/marks.test.ts covers what a real key can and cannot read).
    expect((await h.call('GET', `/api/v1/mark/${alice.activeDecisionId}`)).status).toBe(404);
    const open = new Set(['GET /api/health', 'GET /api/health/db', 'POST /api/v1/sweep', 'POST /api/v1/pair/start', 'POST /api/v1/pair/claim', 'GET /api/v1/mark/:key']);
    for (const route of h.api.routes) {
      const key = `${route.method} ${route.pattern}`;
      if (open.has(key)) continue;
      const path = route.pattern.replace(':id', alice.activeDecisionId);
      const r = await h.call(route.method, path, route.method === 'GET' || route.method === 'DELETE' ? {} : { body: {} });
      expect(r.status, key).toBe(401);
      expect(r.body.ok, key).toBe(false);
    }
    await aliceUntouched();
  });
});

describe('revocation', () => {
  let r: Harness;
  let t: Tenant;
  beforeEach(async () => {
    r = await harness();
    t = await tenant(r, 'carol');
  });

  it('a revoked PC: its token is refused on both PC routes, and its sessions leave the queue', async () => {
    expect((await r.call('DELETE', `/api/v1/me/devices/${t.pc.pcId}`, { as: { user: 'carol' } })).status).toBe(200);
    for (const res of [await r.sync(t.pc), await r.call('GET', '/api/v1/pc/replies', { as: { token: t.pc.token } })]) {
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('pc_revoked');
    }
    const q = await r.call('GET', '/api/v1/me/queue', { as: { user: 'carol' } });
    expect(q.body.sessions).toEqual([]);
    expect(q.body.waits ?? []).toEqual([]);
  });

  it('a revoked phone: its replies are refused, and its queued reply is withdrawn', async () => {
    expect((await r.call('DELETE', `/api/v1/me/devices/${t.phone.deviceId}`, { as: { user: 'carol' } })).status).toBe(200);
    const signed = await r.sign(t.phone, { pcId: t.pc.pcId, sessionId: t.permSession.session_id, waitEventId: t.permWait.wait_event_id }, { action: 'permission_allow', payload: {} });
    const res = await r.call('POST', '/api/v1/me/replies', { as: { user: 'carol' }, body: signed });
    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe('revoked_device');
    const queued = await r.call('GET', '/api/v1/pc/replies', { as: { token: t.pc.token } });
    expect(queued.body.replies).toEqual([]);
    const [row] = await r.sql<{ status: string; signed: unknown }>('select status, signed from public.pending_replies where reply_id = $1', [t.replyId]);
    expect(row!.status).not.toBe('queued');
    expect(row!.signed).toBeNull();
  });

  it('a revoked MCP token: 401 token_revoked', async () => {
    expect((await r.call('DELETE', `/api/v1/me/tokens/${t.mcpTokenId}`, { as: { user: 'carol' } })).status).toBe(200);
    const res = await r.call('POST', '/api/mcp', { as: { token: t.mcp }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(res.status).toBe(401);
    expect(res.body.errorCode).toBe('token_revoked');
  });

  it('an unknown id is 404 and a malformed id is 404, never 500', async () => {
    for (const id of [uuid(), 'not-an-id', "1' or '1'='1", '%00']) {
      const res = await r.call('DELETE', `/api/v1/me/devices/${encodeURIComponent(id)}`, { as: { user: 'carol' } });
      expect(res.status, id).toBe(404);
    }
  });
});
