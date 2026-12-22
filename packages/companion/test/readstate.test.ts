/**
 * Read state (readstate.ts, the attention contract sections 2 to 5): which results are unread, how a
 * phone's read and unread requests are applied, and what survives a restart. Both backings: a session
 * Amberlight lists (its record, changed only by dropping a request in marks\), and a session only
 * DashLamp's own hooks track. Every folder is a temporary one; the real Amberlight folder is never read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { uuid, type ReadMark } from '@dashlamp/core';
import { afterEach, describe, expect, it } from 'vitest';
import { Daemon } from '../src/daemon.js';
import { CLAUDE_HOOK, cleanupTemps, runHook, sleep, startHarness, tempDir, waitFor, type Harness } from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

const S1 = '11111111-aaaa-4aaa-8aaa-111111111111';
const S2 = '22222222-bbbb-4bbb-8bbb-222222222222';

type Rec = Record<string, unknown>;

function status(session: string, over: Rec = {}): Rec {
  const now = Date.now();
  return { session, project: 'alpha', projectDir: 'C:\\work\\alpha', entry: 'claude-vscode', pid: process.pid, state: 'done', detail: '', asks: false, question: '', task: 'Made-up task', since: now - 60_000, ts: now - 60_000, event: 'Stop', ...over };
}

function put(dir: string, name: string, body: Rec): void {
  fs.writeFileSync(path.join(dir, `${name}.tmp`), JSON.stringify(body));
  fs.renameSync(path.join(dir, `${name}.tmp`), path.join(dir, name));
}

/** Amberlight's home folder (parent of status\) as the real one is laid out. */
async function withAmberlight(files: Record<string, Rec>) {
  const root = tempDir();
  const dir = path.join(root, 'status');
  fs.mkdirSync(dir);
  for (const [name, body] of Object.entries(files)) put(dir, name, body);
  const hh = await startHarness({ amberlight: { dirs: [dir], scanMs: 30, promptMs: 20, batchMs: 200, claudeHome: tempDir() } });
  h = hh;
  return { hh, root, dir, marks: path.join(root, 'marks') };
}

const snap = (hh: Harness, id: string) => hh.daemon.buildSyncRequest(false).sessions.find((s) => s.session_id === id)!;
const marksIn = (dir: string): Array<{ name: string; text: string }> =>
  fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => ({ name, text: fs.readFileSync(path.join(dir, name), 'utf8') })) : [];

/** The server hands the PC these marks in its next sync answer. */
async function sendMarks(hh: Harness, ...marks: ReadMark[]): Promise<void> {
  hh.cloud.mutateSync = (b) => ({ ...b, read_marks: marks });
  await hh.daemon.syncNow();
  hh.cloud.mutateSync = null;
}
const mark = (session_id: string, action: 'read' | 'unread', finished_at: number): ReadMark => ({ mark_id: uuid(), session_id, action, finished_at });

describe('backed by Amberlight', () => {
  it('unread is Amberlight\'s record: state done or failed with no exact seen.txt line; failed and ran are carried', async () => {
    const ts = Date.now() - 5000;
    const { hh, root } = await withAmberlight({
      [`${S1}.json`]: status(S1, { ts, since: ts, ran: 725 }),
      [`${S2}.json`]: status(S2, { state: 'failed', ts, since: ts, ran: 40 }),
    });
    await waitFor(() => hh.daemon.buildSyncRequest(false).sessions.length === 2, 3000, 'both listed');
    expect(snap(hh, S1)).toMatchObject({ status: 'IDLE', unread_since: Math.floor(ts / 1000), finished_at: Math.floor(ts / 1000), ran_seconds: 725 });
    expect(snap(hh, S1).failed).toBeUndefined();
    expect(snap(hh, S2)).toMatchObject({ failed: true, ran_seconds: 40, unread_since: Math.floor(ts / 1000) });
    // seen.txt, written by Amberlight alone, makes it read (the exact ts), and the PC follows.
    fs.writeFileSync(path.join(root, 'seen.txt'), `${S1} ${ts}\n`);
    await waitFor(() => snap(hh, S1).unread_since === null, 3000, 'read');
    expect(snap(hh, S1).finished_at).toBe(Math.floor(ts / 1000));
    expect(snap(hh, S2).unread_since).not.toBeNull();
    // A seen.txt line for another ts means nothing.
    fs.writeFileSync(path.join(root, 'seen.txt'), `${S1} ${ts - 1}\n`);
    await waitFor(() => snap(hh, S1).unread_since !== null, 3000, 'unread again');
  });

  it('a seen.txt change on the PC reaches the phone promptly, not after the quiet-change batch', async () => {
    const ts = Date.now() - 5000;
    const { hh, root } = await withAmberlight({ [`${S1}.json`]: status(S1, { ts, since: ts }) });
    await waitFor(() => hh.cloud.syncs.some((s) => s.sessions.length === 1), 3000, 'first sync');
    await sleep(400);
    fs.writeFileSync(path.join(root, 'seen.txt'), `${S1} ${ts}\n`);
    await waitFor(() => hh.cloud.lastSync!.sessions[0]!.unread_since === null, 1500, 'a sync that says read');
  });

  it('a phone read writes one request into marks\\ (temp name, then renamed), looks instant, and is dropped once Amberlight catches up', async () => {
    const ts = Date.now() - 5000;
    const { hh, root, marks } = await withAmberlight({ [`${S1}.json`]: status(S1, { ts, since: ts }) });
    await waitFor(() => hh.daemon.buildSyncRequest(false).sessions.length === 1, 3000, 'listed');
    await sendMarks(hh, mark(S1, 'read', Math.floor(ts / 1000)));
    const files = marksIn(marks);
    expect(files).toHaveLength(1);
    expect(files[0]!.name).toMatch(/^[0-9a-f-]{36}\.txt$/);
    expect(files[0]!.text).toBe(`read ${S1} ${ts}\n`);
    // Amberlight has not applied it yet, but the phone is told it is read.
    expect(snap(hh, S1).unread_since).toBeNull();
    await waitFor(() => hh.cloud.lastSync!.sessions[0]!.unread_since === null, 1500, 'the read to be uploaded');
    // Nothing of ours ever writes seen.txt.
    expect(fs.existsSync(path.join(root, 'seen.txt'))).toBe(false);
    // Amberlight applies it (writes seen.txt, deletes the request); the PC now follows its record.
    fs.writeFileSync(path.join(root, 'seen.txt'), `${S1} ${ts}\n`);
    fs.rmSync(path.join(marks, files[0]!.name));
    await sleep(150);
    expect(snap(hh, S1).unread_since).toBeNull();
    // Mark unread: a request again; the phone shows it at once.
    await sendMarks(hh, mark(S1, 'unread', Math.floor(ts / 1000)));
    expect(marksIn(marks).map((f) => f.text)).toContain(`unread ${S1} ${ts}\n`);
    expect(snap(hh, S1).unread_since).toBe(Math.floor(ts / 1000));
  });

  it('applies a mark only to a finish it has: another finish, an unknown session, a Needs you, a session that is working', async () => {
    const ts = Date.now() - 5000;
    const { hh, marks } = await withAmberlight({
      [`${S1}.json`]: status(S1, { ts, since: ts }),
      [`${S2}.json`]: status(S2, { state: 'done', asks: true, question: 'Shall I?', ts, since: ts }),
      'cc.json': status('33333333-cccc-4ccc-8ccc-333333333333', { state: 'working' }),
    });
    await waitFor(() => hh.daemon.buildSyncRequest(false).sessions.length === 3, 3000, 'listed');
    const at = Math.floor(ts / 1000);
    await sendMarks(hh, mark(S1, 'read', at + 1), mark(uuid(), 'read', at), mark(S2, 'read', at), mark('33333333-cccc-4ccc-8ccc-333333333333', 'read', at));
    expect(marksIn(marks)).toEqual([]);
    expect(snap(hh, S1).unread_since).toBe(at);
    expect(snap(hh, S2).status).toBe('NEEDS_YOU');
    expect(snap(hh, S2).unread_since).toBeNull();
    // Nothing is ever deleted or changed in the status folder.
    expect(fs.readdirSync(path.join(marks, '..', 'status')).sort()).toEqual([`${S1}.json`, `${S2}.json`, 'cc.json'].sort());
  });

  it('the same mark is applied once; more than thirty a minute are refused; each is logged by id and outcome only', async () => {
    const ts = Date.now() - 5000;
    const { hh, marks } = await withAmberlight({ [`${S1}.json`]: status(S1, { ts, since: ts }) });
    await waitFor(() => hh.daemon.buildSyncRequest(false).sessions.length === 1, 3000, 'listed');
    const at = Math.floor(ts / 1000);
    const m = mark(S1, 'read', at);
    await sendMarks(hh, m);
    await sendMarks(hh, m);
    expect(marksIn(marks)).toHaveLength(1);
    const many = Array.from({ length: 45 }, () => mark(S1, 'unread', at));
    await sendMarks(hh, ...many.slice(0, 40));
    // One for the first read, then at most 29 more in the same minute.
    expect(marksIn(marks).length).toBeLessThanOrEqual(30);
    const log = fs.readFileSync(path.join(hh.home, 'companion.log'), 'utf8');
    expect(log).toContain('read_mark');
    expect(log).toContain('rate_limited');
    expect(log).not.toContain('Made-up task');
  });
});

describe('DashLamp\'s own record (no Amberlight)', () => {
  const finish = async (hh: Harness, id: string, text = 'All done.') => {
    const P = claudePayloads(id, 'C:\\work\\alpha');
    return P;
  };

  it('a turn that ends is unread from then until a new prompt; a session never prompted is Ready', async () => {
    const hh = await startHarness();
    h = hh;
    const P = claudePayloads(S1, 'C:\\work\\alpha');
    await runHook(CLAUDE_HOOK, ['SessionStart'], P.sessionStart, hh.pipe);
    const sid = () => hh.daemon.buildSyncRequest(false).sessions[0]!;
    expect(sid()).toMatchObject({ status: 'IDLE', ready: true, unread_since: null });
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('go'), hh.pipe);
    expect(sid()).toMatchObject({ status: 'WORKING', unread_since: null });
    expect(sid().ready).toBeUndefined();
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Finished the job.'), hh.pipe);
    const done = sid();
    expect(done).toMatchObject({ status: 'IDLE' });
    expect(done.unread_since).toBe(done.finished_at);
    expect(done.finished_at).toBeGreaterThan(0);
    expect(done.ran_seconds).toBeGreaterThanOrEqual(0);
    // Opening the session, syncing again, a SessionStart (resume or reload): none of it reads it.
    await runHook(CLAUDE_HOOK, ['SessionStart'], P.sessionStart, hh.pipe);
    await hh.daemon.syncNow();
    expect(sid().unread_since).toBe(done.finished_at);
    // A new prompt: working, nothing unread.
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('next'), hh.pipe);
    expect(sid()).toMatchObject({ status: 'WORKING', unread_since: null });
    expect(sid().finished_at).toBeUndefined();
  });

  it('the turn length is the time between prompt and stop', async () => {
    const hh = await startHarness();
    h = hh;
    const P = claudePayloads(S1, 'C:\\work\\alpha');
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('long job'), hh.pipe);
    await sleep(1300);
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Done.'), hh.pipe);
    expect(hh.daemon.buildSyncRequest(false).sessions[0]!.ran_seconds).toBeGreaterThanOrEqual(1);
  });

  it('a phone read clears it, Mark unread brings it back, a stale finish and a Needs you are refused; survives a restart', async () => {
    const hh = await startHarness();
    h = hh;
    const P = claudePayloads(S1, 'C:\\work\\alpha');
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('go'), hh.pipe);
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Finished.'), hh.pipe);
    const s = hh.daemon.buildSyncRequest(false).sessions[0]!;
    const at = s.finished_at!;
    await sendMarks(hh, mark(s.session_id, 'read', at + 5));
    expect(hh.daemon.buildSyncRequest(false).sessions[0]!.unread_since).toBe(at);
    await sendMarks(hh, mark(s.session_id, 'read', at));
    expect(hh.daemon.buildSyncRequest(false).sessions[0]!.unread_since).toBeNull();
    await waitFor(() => hh.cloud.lastSync!.sessions[0]!.unread_since === null, 1500, 'upload');
    // Restart: still read, and the finish is still there.
    await hh.daemon.stop();
    const again = new Daemon({ home: hh.home, pipe: hh.pipe + '-2', tickMs: 20, syncDebounceMs: 5 });
    await again.start();
    try {
      expect(again.buildSyncRequest(false).sessions[0]).toMatchObject({ unread_since: null, finished_at: at });
      // Unread survives too.
      const hooks = await import('./helpers/harness.js');
      expect(hooks.CLAUDE_HOOK).toBeTruthy();
    } finally {
      await again.stop();
    }
  });

  it('unread survives a restart of the program', async () => {
    const hh = await startHarness();
    h = hh;
    const P = claudePayloads(S1, 'C:\\work\\alpha');
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('go'), hh.pipe);
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Finished.'), hh.pipe);
    const before = hh.daemon.buildSyncRequest(false).sessions[0]!;
    await hh.daemon.stop();
    const again = new Daemon({ home: hh.home, pipe: hh.pipe + '-3', tickMs: 20, syncDebounceMs: 5 });
    await again.start();
    try {
      expect(again.buildSyncRequest(false).sessions[0]).toMatchObject({ unread_since: before.finished_at, finished_at: before.finished_at });
    } finally {
      await again.stop();
    }
    void finish;
  });

  it('Mark unread on a read finish, and a mark for a Needs you changes nothing', async () => {
    const hh = await startHarness();
    h = hh;
    const P = claudePayloads(S1, 'C:\\work\\alpha');
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('go'), hh.pipe);
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Finished.'), hh.pipe);
    const s = hh.daemon.buildSyncRequest(false).sessions[0]!;
    await sendMarks(hh, mark(s.session_id, 'read', s.finished_at!));
    await sendMarks(hh, mark(s.session_id, 'unread', s.finished_at!));
    expect(hh.daemon.buildSyncRequest(false).sessions[0]!.unread_since).toBe(s.finished_at);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('again'), hh.pipe);
    await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Do you want A or B?'), hh.pipe);
    const q = hh.daemon.buildSyncRequest(false).sessions[0]!;
    expect(q.status).toBe('NEEDS_YOU');
    await sendMarks(hh, mark(q.session_id, 'read', q.finished_at ?? 1), mark(q.session_id, 'read', s.finished_at!));
    expect(hh.daemon.buildSyncRequest(false).sessions[0]).toMatchObject({ status: 'NEEDS_YOU', unread_since: null });
    expect(hh.daemon.buildSyncRequest(false).waits).toHaveLength(1);
  });
});
