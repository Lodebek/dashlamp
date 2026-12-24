/**
 * POST /api/v1/pc/sync and GET /api/v1/me/queue: the PC's picture replaces what the server holds,
 * atomically; everything uploaded is re-validated and re-scrubbed with core (security invariant 7);
 * the queue derives UNRESPONSIVE and puts "needs you" first (brief N1).
 */
import { uuid, validateWaitSnapshot, waitDigest, type WaitSnapshot } from '@dashlamp/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { harness, session, wait, type Harness, type Pc } from './helpers.js';
import { KNOCK_GRACE_SECONDS } from '../src/reach.js';

let h: Harness;
let pc: Pc;
const user = 'alice';

beforeEach(async () => {
  h = await harness();
  await h.user(user);
  pc = await h.pairPc(user);
});

const queue = async () => (await h.call('GET', '/api/v1/me/queue', { as: { user } })).body;

describe('replacing the picture', () => {
  it('sessions and waits not in the new sync are removed / closed; new ones appear', async () => {
    const a = session({ title: 'A' });
    const b = session({ title: 'B', status: 'WORKING' });
    const wa = wait(a.session_id);
    await h.sync(pc, { sessions: [a, b], waits: [wa] });
    let q = await queue();
    expect(q.sessions.map((s: { title: string }) => s.title)).toEqual(['A', 'B']);
    expect(q.waits.map((w: { wait_event_id: string }) => w.wait_event_id)).toEqual([wa.wait_event_id]);

    const c = session({ title: 'C', status: 'IDLE' });
    await h.sync(pc, { sessions: [b, c], waits: [] });
    q = await queue();
    expect(q.sessions.map((s: { title: string }) => s.title).sort()).toEqual(['B', 'C']);
    expect(q.waits).toEqual([]);
  });

  it('a bad snapshot anywhere refuses the whole sync and changes nothing', async () => {
    const a = session({ title: 'kept' });
    await h.sync(pc, { sessions: [a] });
    const before = await queue();
    const r = await h.sync(pc, { sessions: [session({ title: 'new' }), { ...session(), status: 'UNRESPONSIVE' }] });
    expect(r.status).toBe(400);
    expect(r.body.errorCode).toBe('invalid_session');
    expect((await queue()).sessions).toEqual(before.sessions);
  });

  it('a wait must belong to a session in the same sync; ids must not repeat', async () => {
    const a = session();
    expect((await h.sync(pc, { sessions: [a], waits: [wait(uuid())] })).body.errorCode).toBe('wait_without_session');
    expect((await h.sync(pc, { sessions: [a, a] })).body.errorCode).toBe('duplicate_session');
    const w = wait(a.session_id);
    expect((await h.sync(pc, { sessions: [a], waits: [w, w] })).body.errorCode).toBe('duplicate_wait');
  });

  it('limits the number of items', async () => {
    const many = Array.from({ length: 101 }, () => session());
    const r = await h.sync(pc, { sessions: many });
    expect(r.status).toBe(400);
    expect(r.body.errorCode).toBe('too_many_items');
  });

  it('two PCs of the same person keep separate pictures', async () => {
    const laptop = await h.pairPc(user, 'Laptop');
    await h.sync(pc, { sessions: [session({ title: 'desk' })] });
    await h.sync(laptop, { sessions: [session({ title: 'laptop' })] });
    await h.sync(pc, { sessions: [] });
    expect((await queue()).sessions.map((s: { title: string }) => s.title)).toEqual(['laptop']);
  });
});

describe('the phone is shown exactly what the PC uploaded', () => {
  // Text a real PC produces after its own cleaning: markers from the scrubber, the cap's ellipsis,
  // emoji, combining marks, CJK, quotes, backslashes, tabs and line breaks.
  const tricky = [
    'Fix \u00e9\u0301 caf\u00e9 \u{1F44D} \u4f60\u597d "quoted" back\\slash\tand\ttabs',
    'token [REDACTED:github-token] and postgres://[REDACTED:url-credentials]@db:5432/app',
    `${'long line '.repeat(500)}`,
  ].join('\n');

  it.each([
    ['a stop', 'stop' as const, {}],
    ['a permission', 'permission' as const, { tool: 'Bash', summary: `Bash: ${tricky}` }],
    [
      'a question',
      'question' as const,
      { questions: [{ question: 'Pick "one" \u{1F600}?', header: 'H\u00e9', options: [{ label: 'A\\B', description: 'd\u0301' }, { label: '\u4f60' }], multiSelect: true }] },
    ],
  ])('%s wait comes back byte for byte, with the same digest, and a second scrub is a no-op', async (_label, kind, detail) => {
    const s = session({ status: 'NEEDS_YOU' });
    // What the companion uploads is already the validator's output.
    const uploaded = validateWaitSnapshot(wait(s.session_id, { kind, assistant_excerpt: tricky, detail }))!;
    expect(uploaded).not.toBeNull();
    expect(validateWaitSnapshot(uploaded)).toEqual(uploaded);
    await h.sync(pc, { sessions: [s], waits: [uploaded] });
    const got = (await queue()).waits[0] as WaitSnapshot;
    for (const k of ['assistant_excerpt', 'detail', 'incomplete', 'wait_event_id', 'session_id', 'kind'] as const) {
      expect(got[k]).toEqual(uploaded[k]);
    }
    expect(await waitDigest(got)).toBe(await waitDigest(uploaded));
  });

  it('stores and returns the incomplete flag, and sets it when its own pass has to change anything', async () => {
    const s = session();
    const whole = wait(s.session_id, { kind: 'permission', detail: { tool: 'Bash', summary: 'npm test' } });
    const cut = wait(s.session_id, { kind: 'permission', detail: { tool: 'Bash', summary: 'npm test' }, incomplete: true });
    const missed = wait(s.session_id, { kind: 'permission', detail: { tool: 'Bash', summary: 'export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE' } });
    await h.sync(pc, { sessions: [s], waits: [whole, cut, missed] });
    const byId = new Map((await queue()).waits.map((w: WaitSnapshot) => [w.wait_event_id, w.incomplete]));
    expect(byId.get(whole.wait_event_id)).toBe(false);
    expect(byId.get(cut.wait_event_id)).toBe(true);
    expect(byId.get(missed.wait_event_id)).toBe(true);
  });
});

describe('never trusting the PC to have cleaned its upload', () => {
  it('re-scrubs secrets the PC missed, in excerpts, titles and permission details, and records the redactions', async () => {
    const a = session({ title: 'deploy with sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
    const w = wait(a.session_id, {
      kind: 'permission',
      assistant_excerpt: 'Connecting with postgres://admin:hunter2-very-secret@db.internal:5432/app now.',
      detail: { tool: 'Bash', summary: 'export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE' },
      redactions: ['openai-key'],
    });
    await h.sync(pc, { sessions: [a], waits: [w] });
    const stored = JSON.stringify(await h.sql('select * from public.sessions')) + JSON.stringify(await h.sql('select * from public.waits'));
    expect(stored).not.toContain('sk-ant-api03');
    expect(stored).not.toContain('hunter2');
    expect(stored).not.toContain('AKIAIOSFODNN7EXAMPLE');
    const q = await queue();
    expect(q.waits[0].redactions).toEqual(expect.arrayContaining(['openai-key', 'url-credentials', 'aws-access-key-id']));
    expect(q.waits[0].assistant_excerpt).toContain('[REDACTED:url-credentials]');
  });

  it('strips bidirectional overrides and control characters, and caps lengths', async () => {
    const a = session({ title: `safe\u202Egnp.exe\u0007${'x'.repeat(300)}` });
    const w = wait(a.session_id, { assistant_excerpt: `hidden\u200B\u2066text ${'y'.repeat(5000)}` });
    await h.sync(pc, { sessions: [a], waits: [w] });
    const q = await queue();
    expect(q.sessions[0].title).not.toMatch(/[\u202E\u0007]/);
    expect(q.sessions[0].title.length).toBeLessThanOrEqual(100);
    expect(q.waits[0].assistant_excerpt).not.toMatch(/[\u200B\u2066]/);
    expect(q.waits[0].assistant_excerpt.length).toBeLessThanOrEqual(4000);
  });

  it('drops fields the contract does not know about', async () => {
    const a = { ...session(), run_on_pc: 'calc.exe' };
    await h.sync(pc, { sessions: [a as never] });
    expect(JSON.stringify(await h.sql('select * from public.sessions'))).not.toContain('calc.exe');
  });
});

describe('what the PC gets back', () => {
  it('rules, decision events after have_event_seq, and every phone including revoked ones', async () => {
    await h.call('POST', '/api/v1/me/rules', { as: { user }, body: { body: 'Run the tests first' } });
    const phone = await h.pairPhone(user);
    const revoked = await h.pairPhone(user, 'Old phone');
    await h.call('DELETE', `/api/v1/me/devices/${revoked.deviceId}`, { as: { user } });
    const mcp = await h.mcpToken(user);
    const propose = async (summary: string) =>
      (
        await h.call('POST', '/api/mcp', {
          as: { token: mcp },
          body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_decision', arguments: { summary } } },
        })
      ).body.result.structuredContent.decision_id;
    const d1 = await propose('Use pnpm');
    const d2 = await propose('Target Node 22');
    await h.call('POST', `/api/v1/me/decisions/${d1}/approve`, { as: { user }, body: {} });
    await h.call('POST', `/api/v1/me/decisions/${d2}/approve`, { as: { user }, body: {} });

    const all = await h.sync(pc);
    expect(all.body.rules).toEqual([expect.objectContaining({ body: 'Run the tests first', enabled: true, project_slug: null })]);
    expect(all.body.events.map((e: { summary: string }) => e.summary)).toEqual(['Use pnpm', 'Target Node 22']);
    expect(all.body.phones).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ device_id: phone.deviceId, revoked: false, fingerprint: phone.fingerprint }),
        expect.objectContaining({ device_id: revoked.deviceId, revoked: true }),
      ]),
    );
    const after = await h.sync(pc, { have_event_seq: all.body.events[0].event_seq });
    expect(after.body.events.map((e: { summary: string }) => e.summary)).toEqual(['Target Node 22']);
    // The response carries exactly the contract's fields and nothing that could be run.
    expect(Object.keys(all.body).sort()).toEqual(['conversation_requests', 'events', 'file_requests', 'looking_for_seconds', 'mark', 'mark_key', 'ok', 'pc_device_id', 'phones', 'read_marks', 'replies', 'rules', 'server_time']);
  });

  it('records the away flag and when the PC was last seen', async () => {
    await h.sync(pc, { away: true });
    let q = await queue();
    expect(q.away).toBe(true);
    expect(q.pcs[0]).toMatchObject({ away: true, last_seen_at: h.now() });
    await h.sync(pc, { away: false });
    q = await queue();
    expect(q.away).toBe(false);
  });
});

describe('the queue', () => {
  it('puts waiting sessions first, oldest wait first, then working, idle, unresponsive, done', async () => {
    const done = session({ title: 'done', status: 'DONE' });
    const idle = session({ title: 'idle', status: 'IDLE' });
    const working = session({ title: 'working', status: 'WORKING' });
    const newer = session({ title: 'waiting 2 min', status: 'NEEDS_YOU' });
    const older = session({ title: 'waiting 6 min', status: 'PERMISSION' });
    await h.sync(pc, {
      sessions: [done, idle, working, newer, older],
      waits: [wait(newer.session_id, { opened_at: h.now() - 120 }), wait(older.session_id, { kind: 'permission', opened_at: h.now() - 360 })],
    });
    expect((await queue()).sessions.map((s: { title: string }) => s.title)).toEqual(['waiting 6 min', 'waiting 2 min', 'working', 'idle', 'done']);
  });

  it('shows a WORKING session as UNRESPONSIVE when its PC has been silent too long', async () => {
    const working = session({ status: 'WORKING' });
    await h.sync(pc, { sessions: [working] });
    h.advance(599);
    expect((await queue()).sessions[0].status).toBe('WORKING');
    // Old check-in: the PC is asked to check in (src/reach.ts) and is not written off while it has
    // time to answer. A PC only checks in when it has news, so silence alone proves nothing.
    h.advance(2);
    expect((await queue()).sessions[0].status).toBe('WORKING');
    h.advance(KNOCK_GRACE_SECONDS);
    expect((await queue()).sessions[0].status).toBe('WORKING');
    h.advance(1);
    expect((await queue()).sessions[0].status).toBe('UNRESPONSIVE');
    // a reply poll counts as a sign of life
    await h.call('GET', '/api/v1/pc/replies', { as: { token: pc.token } });
    expect((await queue()).sessions[0].status).toBe('WORKING');
  });

  it('hides sessions and waits of a revoked PC', async () => {
    const a = session();
    await h.sync(pc, { sessions: [a], waits: [wait(a.session_id)] });
    await h.call('DELETE', `/api/v1/me/devices/${pc.pcId}`, { as: { user } });
    const q = await queue();
    expect(q.sessions).toEqual([]);
    expect(q.waits).toEqual([]);
    expect(q.pcs[0].revoked).toBe(true);
  });

  it('a revoked PC is told so on its next sync', async () => {
    await h.call('DELETE', `/api/v1/me/devices/${pc.pcId}`, { as: { user } });
    const r = await h.sync(pc);
    expect(r.status).toBe(403);
    expect(r.body.errorCode).toBe('pc_revoked');
  });

  it('a question wait carries its options', async () => {
    const a = session({ status: 'QUESTION' });
    const w = wait(a.session_id, {
      kind: 'question',
      detail: { questions: [{ question: 'Which one?', header: 'Pick', options: [{ label: 'First' }, { label: 'Second', description: 'safer' }], multiSelect: false }] },
    });
    await h.sync(pc, { sessions: [a], waits: [w] });
    expect((await queue()).waits[0].detail).toEqual(w.detail);
  });
});
