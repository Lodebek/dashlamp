/**
 * Sessions seen through Amberlight: its status files are read from a folder, listed on the phone
 * without any hook of ours, never answerable from it, and synced gently. Every folder here is a
 * temporary one the test makes; the real status folders are never read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isUuid, validateSessionSnapshot, validateWaitSnapshot, waitDigest, type WaitSnapshot } from '@dashlamp/core';
import { claudeProjectSlug, labelOf, parseStatusFile, readSeenFiles, stableUuid } from '../src/amberlight.js';
import { Daemon } from '../src/daemon.js';
import { CLAUDE_HOOK, cleanupTemps, runHook, sleep, startHarness, tempDir, waitFor, type Harness } from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';

let h: Harness | null = null;
const savedEnv = process.env.DASHLAMP_AMBERLIGHT_DIRS;
afterEach(async () => {
  await h?.stop();
  h = null;
  if (savedEnv === undefined) delete process.env.DASHLAMP_AMBERLIGHT_DIRS;
  else process.env.DASHLAMP_AMBERLIGHT_DIRS = savedEnv;
  cleanupTemps();
});

const S1 = '11111111-aaaa-4aaa-8aaa-111111111111';
const S2 = '22222222-bbbb-4bbb-8bbb-222222222222';
const S3 = '33333333-cccc-4ccc-8ccc-333333333333';

type Rec = Record<string, unknown>;

/** A Claude Code status file as Amberlight's hook writes it (times in milliseconds). */
function claudeFile(session: string, over: Rec = {}): Rec {
  const now = Date.now();
  return {
    session,
    project: 'alpha',
    projectDir: 'C:\\work\\alpha',
    entry: 'claude-vscode',
    pid: process.pid,
    state: 'working',
    detail: '',
    asks: false,
    carry: false,
    question: '',
    task: 'Build the thing',
    since: now - 5000,
    ts: now,
    event: 'UserPromptSubmit',
    ...over,
  };
}

/** A browser tab status file as Amberlight's browser helper writes it. */
function tabFile(tab: number, over: Rec = {}): Rec {
  const now = Date.now();
  return {
    session: `browser-4242-${tab}`,
    project: 'claude.ai',
    projectDir: '',
    entry: 'browser',
    pid: 4242,
    state: 'working',
    detail: '',
    task: 'Planning chat',
    since: now - 5000,
    ts: now,
    tab,
    win: 1,
    browser: 'Chrome',
    tabTitle: 'Planning chat - Claude',
    seen: false,
    why: '',
    ...over,
  };
}

function put(dir: string, name: string, body: Rec | string): void {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const tmp = path.join(dir, `${name}.tmp`);
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, path.join(dir, name));
}

interface Setup {
  hh: Harness;
  dir: string;
  claudeHome: string;
}

async function start(
  over: { config?: Record<string, unknown>; promptMs?: number; batchMs?: number; scanMs?: number; before?: (dir: string) => void } = {},
): Promise<Setup> {
  const dir = tempDir();
  const claudeHome = tempDir();
  over.before?.(dir);
  const hh = await startHarness({
    config: over.config ?? {},
    amberlight: { dirs: [dir], scanMs: over.scanMs ?? 30, promptMs: over.promptMs ?? 20, batchMs: over.batchMs ?? 700, claudeHome },
  });
  h = hh;
  return { hh, dir, claudeHome };
}

const sessionsOf = (hh: Harness) => hh.daemon.buildSyncRequest(false).sessions;
const waitsOf = (hh: Harness) => hh.daemon.buildSyncRequest(false).waits;

describe('what a status file becomes', () => {
  const home = 'C:\\Users\\Tester';
  const parse = (name: string, o: Rec) => parseStatusFile(name, o, Date.now(), home);

  it('maps each state of a Claude Code file', () => {
    expect(parse(`${S1}.json`, claudeFile(S1, { state: 'working' }))).toMatchObject({ status: 'WORKING', needs: false, adapter: 'claude-code' });
    expect(parse(`${S1}.json`, claudeFile(S1, { state: 'ready' }))).toMatchObject({ status: 'IDLE', needs: false, label: 'READY' });
    expect(parse(`${S1}.json`, claudeFile(S1, { state: 'done', asks: false }))).toMatchObject({ status: 'IDLE', needs: false, label: 'NEW' });
    expect(parse(`${S1}.json`, claudeFile(S1, { state: 'failed', ran: 90 }))).toMatchObject({ status: 'IDLE', needs: false, label: 'FAILED', ran: 90, amberUnread: true });
    expect(parse(`${S1}.json`, claudeFile(S1, { state: 'needs', detail: 'Wants to use Bash' }))).toMatchObject({ status: 'NEEDS_YOU', needs: true });
    expect(parse(`${S1}.json`, claudeFile(S1, { state: 'done', asks: true, detail: 'Shall I go on?' }))).toMatchObject({ status: 'NEEDS_YOU', needs: true });
    expect(parse(`${S1}.json`, claudeFile(S1, { state: 'sleeping' }))).toBeNull();
  });

  it('maps each state of a browser tab file, with a stable id and a clean site name', () => {
    const w = parse('browser-4242-7.json', tabFile(7, { state: 'working' }))!;
    expect(w).toMatchObject({ adapter: 'browser', status: 'WORKING', project_slug: 'claude-ai', title: 'Planning chat' });
    expect(isUuid(w.session_id)).toBe(true);
    expect(parse('browser-4242-7.json', tabFile(7, { state: 'done' }))!.session_id).toBe(w.session_id);
    expect(parse('browser-4242-8.json', tabFile(8))!.session_id).not.toBe(w.session_id);
    expect(w.session_id).toBe(stableUuid('amberlight-browser|browser-4242-7.json'));
    expect(parse('browser-4242-7.json', tabFile(7, { state: 'ready' }))).toMatchObject({ status: 'IDLE' });
    expect(parse('browser-4242-7.json', tabFile(7, { state: 'done' }))).toMatchObject({ status: 'IDLE', needs: false });
    // Title falls back to the tab title, then the site; a site with no letters falls back to "browser".
    expect(parse('browser-1-1.json', tabFile(1, { task: '' }))!.title).toBe('Planning chat - Claude');
    expect(parse('browser-1-1.json', tabFile(1, { task: '', tabTitle: '' }))!.title).toBe('claude.ai');
    expect(parse('browser-1-1.json', tabFile(1, { project: '!!!' }))!.project_slug).toBe('browser');
  });

  it('derives the project slug and the transcript path of a Claude Code file', () => {
    const e = parse(`${S1}.json`, claudeFile(S1))!;
    expect(e.project_slug).toBe('alpha');
    expect(e.transcript_candidate).toBe(path.join(home, '.claude', 'projects', 'C--work-alpha', `${S1}.jsonl`));
    expect(claudeProjectSlug('c:\\Users\\Me\\My Project_1')).toBe('c--Users-Me-My-Project-1');
    // A session that is not a UUID is skipped.
    expect(parse('x.json', claudeFile('not-a-uuid'))).toBeNull();
  });

  it('reads times in milliseconds or seconds', () => {
    const ms = parse(`${S1}.json`, claudeFile(S1, { ts: 1_800_000_000_000, since: 1_799_999_990_000 }))!;
    expect([ms.updated_at, ms.since]).toEqual([1_800_000_000, 1_799_999_990]);
    const s = parse(`${S1}.json`, claudeFile(S1, { ts: 1_800_000_000, since: 1_799_999_990 }))!;
    expect([s.updated_at, s.since]).toEqual([1_800_000_000, 1_799_999_990]);
  });
});

describe('what the sync carries', () => {
  it('lists Claude Code sessions and browser tabs, valid, with a non-answerable wait for each that needs you', async () => {
    const { hh, dir } = await start({
      before: (d) => {
        put(d, `${S1}.json`, claudeFile(S1, { state: 'working' }));
        put(d, `${S2}.json`, claudeFile(S2, { state: 'needs', detail: 'Wants to use Bash', projectDir: 'C:\\work\\beta', task: 'Fix the bug' }));
        put(d, `${S3}.json`, claudeFile(S3, { state: 'done', asks: true, detail: 'Which colour do you want?', question: 'Which colour do you want?' }));
        put(d, 'browser-4242-7.json', tabFile(7, { state: 'done' }));
      },
    });
    await waitFor(() => sessionsOf(hh).length === 4, 3000, 'four sessions');
    const req = hh.daemon.buildSyncRequest(false);
    expect(req.sessions.find((s) => s.session_id === S1)!.status).toBe('WORKING');
    expect(req.sessions.find((s) => s.session_id === S2)!.title).toBe('Fix the bug');
    expect(req.sessions.find((s) => s.session_id === S2)!.status).toBe('NEEDS_YOU');
    expect(req.sessions.find((s) => s.session_id === S3)!.status).toBe('NEEDS_YOU');
    expect(req.sessions.find((s) => s.adapter === 'browser')).toMatchObject({ status: 'IDLE', project_slug: 'claude-ai' });
    for (const s of req.sessions) expect(validateSessionSnapshot(s)).toEqual(s);
    // The two that need you each have a wait that cannot be answered from the phone. The finished tab nobody has
    // looked at is a New result: unread, with no wait (a made-up wait is exactly what the attention model replaced).
    const tab = req.sessions.find((s) => s.adapter === 'browser')!;
    expect(tab.unread_since).toBe(tab.finished_at);
    expect(tab.unread_since).toBeGreaterThan(0);
    expect(req.waits.map((w) => w.session_id).sort()).toEqual([S2, S3].sort());
    for (const w of req.waits) {
      expect(w).toMatchObject({ kind: 'stop', answerable: false });
      expect(validateWaitSnapshot(w)).toEqual(w);
    }
    const q = req.waits.find((w) => w.session_id === S3)!;
    expect(q.assistant_excerpt).toBe('Which colour do you want?');
    // The ids stay put from one sync to the next, and every session has the wait it needs.
    const again = hh.daemon.buildSyncRequest(false);
    expect(again.waits.map((w) => w.wait_event_id).sort()).toEqual(req.waits.map((w) => w.wait_event_id).sort());
    const idle = JSON.stringify(req.waits.map((w) => w.opened_at));
    expect(idle).not.toContain('null');
    // A new reply from the same needs-you state keeps the id; a new state makes a new one.
    const before = req.waits.find((w) => w.session_id === S2)!.wait_event_id;
    const text = JSON.parse(fs.readFileSync(path.join(dir, `${S2}.json`), 'utf8')) as Rec;
    put(dir, `${S2}.json`, { ...text, detail: 'Wants to use Edit', ts: Date.now() });
    await waitFor(() => waitsOf(hh).find((w) => w.session_id === S2)?.assistant_excerpt === 'Wants to use Edit', 3000, 'new detail');
    expect(waitsOf(hh).find((w) => w.session_id === S2)!.wait_event_id).toBe(before);
    put(dir, `${S2}.json`, { ...text, state: 'working', since: Date.now() });
    await waitFor(() => !waitsOf(hh).some((w) => w.session_id === S2), 3000, 'the wait to close');
    put(dir, `${S2}.json`, { ...text, state: 'needs', since: Date.now() + 1000 });
    await waitFor(() => waitsOf(hh).some((w) => w.session_id === S2), 3000, 'a new wait');
    expect(waitsOf(hh).find((w) => w.session_id === S2)!.wait_event_id).not.toBe(before);
  });

  it('is sent to the cloud and passes the validators there', async () => {
    const { hh } = await start({
      before: (d) => {
        put(d, `${S1}.json`, claudeFile(S1, { state: 'needs', detail: 'Plan ready for your review' }));
        put(d, 'browser-4242-7.json', tabFile(7));
      },
    });
    await waitFor(() => hh.cloud.syncs.some((s) => s.sessions.length === 2), 4000, 'a sync with both');
    const sync = hh.cloud.syncs.find((s) => s.sessions.length === 2)!;
    for (const s of sync.sessions) expect(validateSessionSnapshot(s)).toEqual(s);
    expect(sync.waits).toHaveLength(1);
    expect(validateWaitSnapshot(sync.waits[0])).toEqual(sync.waits[0]);
    expect(sync.waits[0]).toMatchObject({ session_id: S1, answerable: false });
  });

  it('scrubs a secret in a status file before it leaves', async () => {
    const key = `sk-${'a1B2c3D4'.repeat(5)}`;
    const { hh } = await start({
      before: (d) => put(d, `${S1}.json`, claudeFile(S1, { state: 'needs', detail: `Use ${key}?`, task: `Deploy with ${key}` })),
    });
    await waitFor(() => sessionsOf(hh).length === 1, 3000);
    const all = JSON.stringify(hh.daemon.buildSyncRequest(false));
    expect(all).not.toContain(key);
    expect(all).toContain('[REDACTED');
  });

  it('keeps to the server limits, DashLamp-tracked sessions first and then the newest seen ones', async () => {
    const dir = tempDir();
    for (let i = 0; i < 105; i++) {
      const id = `${String(i).padStart(8, '0')}-aaaa-4aaa-8aaa-111111111111`;
      put(dir, `${id}.json`, claudeFile(id, { state: 'needs', detail: 'x', ts: Date.now() - i * 1000, task: `t${i}` }));
    }
    const hh = await startHarness({ amberlight: { dirs: [dir], scanMs: 30, claudeHome: tempDir() } });
    h = hh;
    await waitFor(() => sessionsOf(hh).length >= 100, 3000);
    const hooked = claudePayloads('55555555-5555-4555-8555-555555555555', 'C:\\work\\hooked');
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], hooked.prompt('hooked one'), hh.pipe);
    const req = hh.daemon.buildSyncRequest(false);
    expect(req.sessions).toHaveLength(100);
    expect(req.waits.length).toBeLessThanOrEqual(100);
    expect(req.sessions[0]!.title).toBe('hooked one');
    // Newest first: the oldest seen ones are the ones left out.
    const titles = new Set(req.sessions.map((s) => s.title));
    expect(titles.has('t0')).toBe(true);
    expect(titles.has('t104')).toBe(false);
  });
});

describe('files that are not usable', () => {
  it('skips a file that is not JSON, half written, too big, stale or not a session, and keeps the good ones', async () => {
    const { hh } = await start({
      before: (d) => {
        put(d, `${S1}.json`, claudeFile(S1));
        put(d, 'broken.json', '{"session": "' + S2);
        put(d, 'text.json', 'hello');
        put(d, 'array.json', '[]');
        put(d, 'bad-session.json', claudeFile('not-a-uuid'));
        put(d, 'bad-state.json', claudeFile(S3, { state: 'dancing' }));
        put(d, 'notes.txt', 'not a status file');
        put(d, `${S3}.json`, claudeFile(S3, { pid: 0 }));
        const old = new Date(Date.now() - 25 * 3600 * 1000);
        fs.utimesSync(path.join(d, `${S3}.json`), old, old);
      },
    });
    await waitFor(() => sessionsOf(hh).length >= 1, 3000);
    await sleep(150);
    expect(sessionsOf(hh).map((s) => s.session_id)).toEqual([S1]);
  });

  it('takes a half written file once it is whole', async () => {
    const { hh, dir } = await start();
    fs.writeFileSync(path.join(dir, `${S1}.json`), '{"session":');
    await sleep(120);
    expect(sessionsOf(hh)).toHaveLength(0);
    put(dir, `${S1}.json`, claudeFile(S1));
    await waitFor(() => sessionsOf(hh).length === 1, 3000, 'the whole file');
  });

  it('drops a seen session when its file goes away or grows stale', async () => {
    const { hh, dir } = await start({ before: (d) => put(d, `${S1}.json`, claudeFile(S1, { state: 'needs', detail: 'q?' })) });
    await waitFor(() => sessionsOf(hh).length === 1, 3000);
    expect(waitsOf(hh)).toHaveLength(1);
    fs.rmSync(path.join(dir, `${S1}.json`));
    await waitFor(() => sessionsOf(hh).length === 0, 3000, 'the session to go');
    expect(waitsOf(hh)).toHaveLength(0);
    put(dir, `${S2}.json`, claudeFile(S2, { pid: 0 }));
    await waitFor(() => sessionsOf(hh).length === 1, 3000);
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    fs.utimesSync(path.join(dir, `${S2}.json`), old, old);
    await waitFor(() => sessionsOf(hh).length === 0, 3000, 'the stale session to go');
  });
});

describe('a session DashLamp already tracks', () => {
  it('is listed from its own hook only, and keeps its own waits', async () => {
    const { hh } = await start({ before: (d) => put(d, `${S1}.json`, claudeFile(S1, { state: 'needs', detail: 'Wants to use Bash' })) });
    await waitFor(() => sessionsOf(hh).length === 1, 3000);
    expect(sessionsOf(hh)[0]!.session_id).toBe(S1);
    const P = claudePayloads(S1, 'C:\\work\\alpha');
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('hooked prompt'), hh.pipe);
    const req = hh.daemon.buildSyncRequest(false);
    expect(req.sessions).toHaveLength(1);
    expect(req.sessions[0]!.title).toBe('hooked prompt');
    expect(req.sessions[0]!.session_id).not.toBe(S1);
    expect(req.waits).toHaveLength(0);
    const st = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>;
    expect((st.sessions as unknown[]).length).toBe(1);
    expect(st.amberlight).toMatchObject({ state: 'on', sessions: 0, tabs: 0 });
  });
});

describe('sync timing', () => {
  const syncCount = (hh: Harness): number => hh.cloud.syncs.length;

  it('a seen session needing you syncs promptly; a working or idle flip waits for the batch', async () => {
    const { hh, dir } = await start({
      batchMs: 900,
      promptMs: 20,
      before: (d) => {
        put(d, `${S1}.json`, claudeFile(S1, { state: 'working' }));
      },
    });
    // The first sync happens at start. Wait until things are quiet.
    await waitFor(() => hh.cloud.syncs.some((s) => s.sessions.length === 1), 3000, 'first sync');
    await sleep(1300);
    let n = syncCount(hh);

    // A flip that is not about attention (working to ready): nothing until the batch time has passed.
    put(dir, `${S1}.json`, claudeFile(S1, { state: 'ready', ts: Date.now() }));
    await sleep(500);
    expect(syncCount(hh)).toBe(n);
    await waitFor(() => syncCount(hh) > n, 2500, 'the batched sync');
    expect(hh.cloud.lastSync!.sessions[0]).toMatchObject({ status: 'IDLE', ready: true, unread_since: null });
    await sleep(300);
    n = syncCount(hh);

    // A new result is attention too (the bar goes blue): prompt, not batched.
    const tn = Date.now();
    put(dir, `${S1}.json`, claudeFile(S1, { state: 'done', ts: Date.now(), since: Date.now() }));
    await waitFor(() => syncCount(hh) > n, 800, 'the prompt sync for a new result');
    expect(Date.now() - tn).toBeLessThan(800);
    expect(hh.cloud.lastSync!.sessions[0]!.unread_since).toBeGreaterThan(0);
    await sleep(300);
    n = syncCount(hh);

    // Entering needs-you: prompt, well before the batch time.
    const t0 = Date.now();
    put(dir, `${S1}.json`, claudeFile(S1, { state: 'needs', detail: 'Wants to use Bash', ts: Date.now(), since: Date.now() }));
    await waitFor(() => syncCount(hh) > n, 800, 'the prompt sync');
    expect(Date.now() - t0).toBeLessThan(800);
    expect(hh.cloud.lastSync!.waits).toHaveLength(1);
    await sleep(200);
    n = syncCount(hh);

    // Leaving it: prompt again.
    put(dir, `${S1}.json`, claudeFile(S1, { state: 'working', ts: Date.now() }));
    await waitFor(() => syncCount(hh) > n, 800, 'the prompt sync for leaving');
    expect(hh.cloud.lastSync!.waits).toHaveLength(0);
  });

  it('several quiet changes make one sync', async () => {
    const { hh, dir } = await start({ batchMs: 600, before: (d) => put(d, `${S1}.json`, claudeFile(S1)) });
    await waitFor(() => hh.cloud.syncs.length > 0, 3000);
    await sleep(1000);
    const n = syncCount(hh);
    for (let i = 0; i < 5; i++) {
      put(dir, `${S1}.json`, claudeFile(S1, { task: `step ${i}`, ts: Date.now() + i }));
      await sleep(60);
    }
    await sleep(1500);
    expect(syncCount(hh) - n).toBe(1);
  });

  it('a change to a session DashLamp tracks itself causes no sync of its own', async () => {
    const { hh, dir } = await start({ batchMs: 300, before: (d) => put(d, `${S1}.json`, claudeFile(S1)) });
    await waitFor(() => sessionsOf(hh).length === 1, 3000);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], claudePayloads(S1, 'C:\\work\\alpha').prompt('mine'), hh.pipe);
    await sleep(800);
    const n = syncCount(hh);
    put(dir, `${S1}.json`, claudeFile(S1, { state: 'needs', detail: 'q', ts: Date.now() }));
    await sleep(900);
    expect(syncCount(hh)).toBe(n);
  });
});

describe('a reply from the phone', () => {
  it('can never be delivered to a seen session', async () => {
    const { hh } = await start({ before: (d) => put(d, `${S1}.json`, claudeFile(S1, { state: 'needs', detail: 'Wants to use Bash' })) });
    await waitFor(() => waitsOf(hh).length === 1, 3000);
    await hh.daemon.syncNow();
    const wait: WaitSnapshot = hh.cloud.lastSync!.waits[0]!;
    expect(wait.answerable).toBe(false);
    for (const action of ['reply', 'release', 'permission_allow'] as const) {
      const env = hh.phone.envelope(
        { pc_device_id: hh.cloud.pcDeviceId, session_id: wait.session_id, wait_event_id: wait.wait_event_id, wait_digest: await waitDigest(wait) },
        action,
        action === 'reply' ? { text: 'go ahead' } : {},
      );
      await hh.daemon.processReplies([await hh.phone.sign(env)]);
    }
    expect(hh.daemon.openWaits()).toHaveLength(0);
    await hh.daemon.syncNow();
    expect(hh.cloud.acks.filter((a) => a.result === 'delivered')).toHaveLength(0);
    expect(hh.cloud.acks.filter((a) => a.result === 'rejected').map((a) => a.reason)).toEqual(['no_such_wait', 'no_such_wait', 'no_such_wait']);
  });
});

describe('a conversation request for a seen session', () => {
  it('is answered from the derived transcript path, and a browser tab is skipped', async () => {
    const claudeHome = tempDir();
    const projects = path.join(claudeHome, '.claude', 'projects', claudeProjectSlug('C:\\work\\alpha'));
    fs.mkdirSync(projects, { recursive: true });
    const line = (o: unknown): string => JSON.stringify(o);
    fs.writeFileSync(
      path.join(projects, `${S1}.jsonl`),
      [
        line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Please build the app' }] } }),
        line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Building now.' }] } }),
      ].join('\n') + '\n',
    );
    const dir = tempDir();
    put(dir, `${S1}.json`, claudeFile(S1));
    put(dir, 'browser-4242-7.json', tabFile(7));
    const hh = await startHarness({ amberlight: { dirs: [dir], scanMs: 30, claudeHome } });
    h = hh;
    await hh.phone.makeReadingKey();
    hh.cloud.phones = [hh.phone.listing()];
    await waitFor(() => sessionsOf(hh).length === 2, 3000);
    const tab = sessionsOf(hh).find((s) => s.adapter === 'browser')!;

    hh.cloud.conversationRequests = [{ session_id: tab.session_id, before: null, requested_at: Math.floor(Date.now() / 1000) }];
    await hh.daemon.syncNow();
    await hh.daemon.syncNow();
    await sleep(200);
    // A tab has no conversation: told so once, with a page that holds nothing.
    expect(hh.cloud.conversationUploads.map((u) => (u as { page: { total: number } }).page.total)).toEqual([0]);

    hh.cloud.conversationRequests = [{ session_id: S1, before: null, requested_at: Math.floor(Date.now() / 1000) + 1 }];
    await hh.daemon.syncNow();
    await waitFor(() => hh.cloud.conversationUploads.length === 2, 8000, 'the sealed page');
    const up = hh.cloud.conversationUploads[1] as { page: { session_id: string; total: number } };
    expect(up.page.session_id).toBe(S1);
    expect(up.page.total).toBe(2);
    expect(hh.cloud.conversationUploadRaw[1]).not.toContain('Please build the app');
  });
});

describe('turning it off', () => {
  it('reads nothing when read_amberlight is false', async () => {
    const { hh } = await start({ config: { read_amberlight: false }, before: (d) => put(d, `${S1}.json`, claudeFile(S1)) });
    await sleep(200);
    expect(sessionsOf(hh)).toHaveLength(0);
    const st = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>;
    expect(st.amberlight).toEqual({ state: 'off', sessions: 0, tabs: 0 });
  });

  it('reads nothing when DASHLAMP_AMBERLIGHT_DIRS is empty, and reads the folders it names otherwise', async () => {
    const dir = tempDir();
    put(dir, `${S1}.json`, claudeFile(S1));
    process.env.DASHLAMP_AMBERLIGHT_DIRS = '';
    const off = await startHarness();
    h = off;
    await sleep(150);
    expect(sessionsOf(off)).toHaveLength(0);
    expect(((await off.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>).amberlight).toMatchObject({ state: 'off' });
    await off.stop();

    process.env.DASHLAMP_AMBERLIGHT_DIRS = [path.join(dir, 'missing'), dir].join(path.delimiter);
    const on = await startHarness();
    h = on;
    await waitFor(() => sessionsOf(on).length === 1, 3000, 'the session from the named folder');
    expect(((await on.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>).amberlight).toMatchObject({ state: 'on', sessions: 1 });
  });

  it('says so when the folders are not there', async () => {
    const hh = await startHarness({ amberlight: { dirs: [path.join(tempDir(), 'nope')], scanMs: 30 } });
    h = hh;
    await sleep(100);
    expect(sessionsOf(hh)).toHaveLength(0);
    expect(((await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>).amberlight).toMatchObject({ state: 'not_found' });
  });
});

describe('Amberlight\'s own labels, reproduced', () => {
  const E = { amberId: 'x', rawTs: 1000, fileSeen: false, asks: false };
  const none = new Map<string, number>();

  it('follows the attention contract: needs, asking, new, failed, working, ready, idle', () => {
    expect(labelOf({ ...E, state: 'needs' }, none)).toBe('NEEDS YOU');
    expect(labelOf({ ...E, state: 'done', asks: true }, none)).toBe('NEEDS YOU');
    expect(labelOf({ ...E, state: 'done' }, none)).toBe('NEW');
    expect(labelOf({ ...E, state: 'failed' }, none)).toBe('FAILED');
    expect(labelOf({ ...E, state: 'working' }, none)).toBe('WORKING');
    expect(labelOf({ ...E, state: 'ready' }, none)).toBe('READY');
  });

  it('a finished session is IDLE once seen.txt holds its id with the very same ts, and NEW again after anything newer', () => {
    expect(labelOf({ ...E, state: 'done' }, new Map([['x', 1000]]))).toBe('IDLE');
    expect(labelOf({ ...E, state: 'failed' }, new Map([['x', 1000]]))).toBe('IDLE');
    expect(labelOf({ ...E, state: 'done' }, new Map([['x', 999]]))).toBe('NEW');
    expect(labelOf({ ...E, state: 'done' }, new Map([['other', 1000]]))).toBe('NEW');
    // Needs you is not "unread": no seen.txt line clears it (the contract, section 2).
    expect(labelOf({ ...E, state: 'done', asks: true }, new Map([['x', 1000]]))).toBe('NEEDS YOU');
    // seen.txt means nothing for a session that is not finished.
    expect(labelOf({ ...E, state: 'working' }, new Map([['x', 1000]]))).toBe('WORKING');
    expect(labelOf({ ...E, state: 'needs' }, new Map([['x', 1000]]))).toBe('NEEDS YOU');
    // A browser tab says so itself.
    expect(labelOf({ ...E, state: 'done', fileSeen: true }, none)).toBe('IDLE');
  });

  it('reads seen.txt from beside the status folder, and tolerates a missing or messy one', () => {
    const root = tempDir();
    const dir = path.join(root, 'status');
    fs.mkdirSync(dir);
    expect(readSeenFiles([dir]).size).toBe(0);
    fs.writeFileSync(path.join(root, 'seen.txt'), `abc 123\r\nbroken\r\n\r\nbrowser-1-2 1800000000123\n`);
    expect([...readSeenFiles([dir])]).toEqual([['abc', 123], ['browser-1-2', 1800000000123]]);
  });

  it('parses with the exact ts, so a session is seen only for the turn that was looked at', () => {
    const ts = 1_800_000_000_123;
    const seen = new Map([[S1, ts]]);
    expect(parseStatusFile(`${S1}.json`, claudeFile(S1, { state: 'done', ts }), Date.now(), 'C:\\h', seen)).toMatchObject({ label: 'IDLE', status: 'IDLE' });
    expect(parseStatusFile(`${S1}.json`, claudeFile(S1, { state: 'done', ts: ts + 5 }), Date.now(), 'C:\\h', seen)).toMatchObject({ label: 'NEW' });
  });
});

describe('the whole list, as Amberlight shows it', () => {
  const uid = (n: number): string => `aaaaaaa${n.toString(16)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;

  /** The mix from the real PC, with made-up names: 15 sessions in all. */
  it('the 15-session mix: every one is uploaded, each with the status and wait its Amberlight label calls for', async () => {
    const root = tempDir();
    const dir = path.join(root, 'status');
    fs.mkdirSync(dir);
    const now = Date.now();
    const hours = (n: number): number => now - n * 3600 * 1000;
    // Seen by Amberlight: 5 finished Claude Code sessions the person has looked at (hours old), 3 finished browser chats
    // the extension saw looked at, 1 that needs the person, 1 working.
    const seenLines: string[] = [];
    for (let n = 0; n < 5; n++) {
      const ts = hours(2 + n * 3);
      put(dir, `${uid(n)}.json`, claudeFile(uid(n), { state: 'done', task: `Old job ${n}`, since: ts - 60_000, ts }));
      seenLines.push(`${uid(n)} ${ts}`);
    }
    for (let n = 1; n <= 3; n++) put(dir, `browser-4242-${n}.json`, tabFile(n, { state: 'done', seen: true, task: `Chat ${n}`, ts: hours(5 + n) }));
    put(dir, `${uid(10)}.json`, claudeFile(uid(10), { state: 'needs', detail: 'Wants to use Bash', task: 'Waiting job', ts: hours(1) }));
    put(dir, `${uid(11)}.json`, claudeFile(uid(11), { state: 'working', task: 'Busy job' }));
    fs.writeFileSync(path.join(root, 'seen.txt'), seenLines.join('\r\n'));

    const hh = await startHarness({ amberlight: { dirs: [dir], scanMs: 30, promptMs: 20, batchMs: 700, claudeHome: tempDir() } });
    h = hh;
    // Hooked by DashLamp: 4 that ended and 1 that stopped on a question.
    for (let n = 20; n < 24; n++) {
      const P = claudePayloads(uid(n), `C:\\work\\hooked${n}`);
      await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt(`Hooked ${n}`), hh.pipe);
      await runHook(CLAUDE_HOOK, ['SessionEnd'], P.sessionEnd, hh.pipe);
    }
    const Q = claudePayloads(uid(30), 'C:\\work\\hookedq');
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], Q.prompt('Hooked question'), hh.pipe);
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], Q.stop('Shall I go on?'), hh.pipe);
    await waitFor(() => sessionsOf(hh).length === 15, 4000, 'fifteen sessions');

    const req = hh.daemon.buildSyncRequest(false);
    expect(req.sessions).toHaveLength(15);
    const by = (status: string, adapter?: string) => req.sessions.filter((s) => s.status === status && (!adapter || s.adapter === adapter));
    expect(by('DONE', 'claude-code')).toHaveLength(4);
    expect(by('NEEDS_YOU', 'claude-code')).toHaveLength(2); // one hooked, one seen
    expect(by('IDLE', 'claude-code')).toHaveLength(5);
    expect(by('IDLE', 'browser')).toHaveLength(3);
    expect(by('WORKING')).toHaveLength(1);
    // Looked at, so IDLE: nothing waits on the person for them. Only the two that need the person have a wait.
    const idleIds = new Set(by('IDLE').map((s) => s.session_id));
    expect(req.waits.filter((w) => idleIds.has(w.session_id))).toHaveLength(0);
    expect(req.waits.map((w) => w.session_id).sort()).toEqual([uid(10), by('NEEDS_YOU').find((s) => s.session_id !== uid(10))!.session_id].sort());
    // Not looked at yet (seen.txt forgets them): the five become New results, unread, and gain no wait.
    expect(req.sessions.filter((s) => s.unread_since)).toHaveLength(0);
    fs.writeFileSync(path.join(root, 'seen.txt'), '');
    await waitFor(() => hh.daemon.buildSyncRequest(false).sessions.filter((s) => s.unread_since).length === 5, 3000, 'five unread results');
    expect(hh.daemon.buildSyncRequest(false).waits).toHaveLength(2);
    expect(hh.daemon.buildSyncRequest(false).sessions).toHaveLength(15);
  });
});

describe('a restart of the PC program', () => {
  it('a hooked session that needed the person still does, and is shown as answered at the desk', async () => {
    const hh = await startHarness();
    h = hh;
    const P = claudePayloads(S1, 'C:\\work\\alpha');
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('start'), hh.pipe);
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Shall I go on?'), hh.pipe);
    const before = hh.daemon.buildSyncRequest(false);
    expect(before.sessions[0]!.status).toBe('NEEDS_YOU');
    expect(before.waits).toHaveLength(1);
    await hh.daemon.stop();
    const again = new Daemon({ home: hh.home, pipe: hh.pipe + '-2', tickMs: 20, syncDebounceMs: 5 });
    await again.start();
    try {
      const after = again.buildSyncRequest(false);
      expect(after.sessions).toHaveLength(1);
      expect(after.sessions[0]!.status).toBe('NEEDS_YOU');
      expect(after.waits).toHaveLength(1);
      expect(after.waits[0]).toMatchObject({ session_id: before.sessions[0]!.session_id, kind: 'stop', answerable: false });
      // The same id every time, so the phone does not see a new question at each sync.
      expect(again.buildSyncRequest(false).waits[0]!.wait_event_id).toBe(after.waits[0]!.wait_event_id);
    } finally {
      await again.stop();
    }
  });
});
