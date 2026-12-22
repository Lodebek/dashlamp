import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { sendCommand } from '../src/client.js';
import { Daemon } from '../src/daemon.js';
import { saveCredentials } from '../src/stores.js';
import {
  CLAUDE_HOOK,
  cleanupTemps,
  hookRequest,
  runHook,
  sleep,
  startHarness,
  tempDir,
  testPipe,
  waitFor,
  type Harness,
} from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

const A = claudePayloads('11111111-1111-4111-8111-111111111111', 'C:\\work\\alpha');
const B = claudePayloads('22222222-2222-4222-8222-222222222222', 'C:\\work\\beta');

describe('fail open', () => {
  it('companion not running: the real hook exits 0, prints nothing, in under 500 ms', async () => {
    const home = tempDir();
    const r = await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('x'), testPipe(home));
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(r.ms).toBeLessThan(500);
  });

  it('companion dies while a hook is waiting: the hook exits 0 with no output', async () => {
    h = await startHarness();
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('x?'), hh.pipe);
    await waitFor(() => hh.daemon.openWaits().find((w) => w.answerable));
    hh.daemon.crashForTest();
    const r = await hook;
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  const BIN = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  it.skipIf(!fs.existsSync(BIN))('the companion process is killed outright while a hook waits: the hook exits 0, no output', async () => {
    h = await startHarness();
    const hh = h;
    await hh.daemon.stop(); // use a separate process instead of the in-process daemon
    const env = { ...process.env, DASHLAMP_HOME: hh.home, DASHLAMP_PIPE: hh.pipe };
    const daemon = spawn(process.execPath, [BIN, 'start'], { env, stdio: 'ignore', windowsHide: true });
    try {
      const ready = async (): Promise<boolean> => {
        try {
          return (await sendCommand(hh.pipe, { t: 'cmd', cmd: 'away', on: true }, 500)).ok;
        } catch {
          return false;
        }
      };
      const deadline = Date.now() + 8000;
      while (!(await ready())) {
        if (Date.now() > deadline) throw new Error('daemon did not start');
        await sleep(50);
      }
      const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('x?'), hh.pipe);
      const held = async (): Promise<boolean> => {
        const s = (await sendCommand(hh.pipe, { t: 'cmd', cmd: 'status' })) as unknown as { waits: { answerable: boolean }[] };
        return s.waits.some((w) => w.answerable);
      };
      while (!(await held())) await sleep(30);
      daemon.kill('SIGKILL');
      const r = await hook;
      expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    } finally {
      daemon.kill('SIGKILL');
    }
  });

  it('cloud unreachable: hooks still answer in time, the daemon stays up and keeps trying', async () => {
    h = await startHarness({ config: { hold_timeouts: { stop_seconds: 0.6, permission_seconds: 0.6, question_seconds: 0.6 } } });
    const hh = h;
    await hh.cloud.stop();
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const started = Date.now();
    const r = await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('x?'), hh.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(Date.now() - started).toBeLessThan(5000);
    const p = await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('hi'), hh.pipe);
    expect(p.code).toBe(0);
    expect(p.ms).toBeLessThan(2000);
    const s = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as unknown as { ok: boolean; last_sync_error: string };
    expect(s.ok).toBe(true);
    expect(s.last_sync_error).toBe('network');
  });

  it('cloud that never answers does not hold up hooks', async () => {
    h = await startHarness({ config: { hold_timeouts: { stop_seconds: 0.5, permission_seconds: 0.5, question_seconds: 0.5 } } });
    h.cloud.mode = 'hang';
    await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const r = await runHook(CLAUDE_HOOK, ['PermissionRequest'], A.permission, h.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(r.ms).toBeLessThan(4000);
  });

  it('garbage on the pipe gets a pass, never a crash', async () => {
    h = await startHarness();
    const net = await import('node:net');
    const answer = await new Promise<string>((resolve) => {
      const s = net.createConnection(h!.pipe, () => s.write('{"t":"hook","adapter":"evil","event":"Stop"}\n'));
      let buf = '';
      s.setEncoding('utf8');
      s.on('data', (d: string) => (buf += d));
      s.on('close', () => resolve(buf));
    });
    expect(JSON.parse(answer)).toEqual({ t: 'result', action: 'pass' });
    expect((await h.daemon.handleCommand({ t: 'cmd', cmd: 'status' })).ok).toBe(true);
  });
});

describe('away and the desk', () => {
  it('share_at_desk off, at the desk (block-when-away): a stop is not held, only recorded as not answerable, and nothing is sent', async () => {
    h = await startHarness({ config: { share_at_desk: false } });
    const r = await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('Done?'), h.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(r.ms).toBeLessThan(2000);
    expect(h.daemon.openWaits()).toEqual([expect.objectContaining({ kind: 'stop', answerable: false })]);
    const p = await runHook(CLAUDE_HOOK, ['PermissionRequest'], A.permission, h.pipe);
    expect(p).toMatchObject({ code: 0, stdout: '' });
    await sleep(100);
    expect(h.cloud.syncs).toHaveLength(0);
    expect(h.cloud.replyPolls).toBe(0);
  });

  it('share_at_desk off: a prompt at the desk releases every held stop (block-when-away), so the desk is never trapped', async () => {
    h = await startHarness({ config: { share_at_desk: false } });
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const held = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('Waiting?'), hh.pipe);
    const perm = runHook(CLAUDE_HOOK, ['PermissionRequest'], B.permission, hh.pipe);
    await waitFor(() => hh.daemon.openWaits().filter((w) => w.answerable).length === 2);
    const p = await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], B.prompt('DESK-PROMPT-TEXT'), hh.pipe);
    expect(p.code).toBe(0);
    expect(await held).toMatchObject({ code: 0, stdout: '' });
    expect(await perm).toMatchObject({ code: 0, stdout: '' });
    const status = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as unknown as { away: boolean };
    expect(status.away).toBe(false);
    // One last sync says so, and it was built before the desk prompt was recorded.
    const last = await waitFor(() => hh.cloud.syncs.find((s) => !s.away), 5000, 'the back-at-desk sync');
    expect(last.waits.every((w) => !w.answerable)).toBe(true);
    expect(JSON.stringify(last)).not.toContain('DESK-PROMPT-TEXT');
    await sleep(100);
    const n = hh.cloud.syncs.length;
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('more desk work'), hh.pipe);
    await sleep(100);
    expect(hh.cloud.syncs.length).toBe(n);
  });

  it('share_at_desk off: block-always holds a stop even at the desk; the next desk prompt releases it', async () => {
    h = await startHarness({ config: { stop_strategy: 'block-always', share_at_desk: false } });
    const hh = h;
    const held = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('Done.'), hh.pipe);
    await waitFor(() => hh.daemon.openWaits().find((w) => w.answerable));
    await sleep(100);
    expect(hh.cloud.syncs).toHaveLength(0); // held, but nothing sent: the user is at the desk
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], B.prompt('other session'), hh.pipe);
    expect(await held).toMatchObject({ code: 0, stdout: '' });
  });

  it('share_at_desk off: `away off` also releases held hooks', async () => {
    h = await startHarness({ config: { share_at_desk: false } });
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const held = runHook(CLAUDE_HOOK, ['PermissionRequest'], A.question, hh.pipe);
    await waitFor(() => hh.daemon.openWaits().find((w) => w.answerable && w.kind === 'question'));
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: false });
    expect(await held).toMatchObject({ code: 0, stdout: '' });
  });

  it('rewake: background stops stay answerable at the desk; only that session’s own prompt releases its stop', async () => {
    h = await startHarness({ config: { stop_strategy: 'rewake' } });
    const hh = h;
    const a = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'rewake'], A.stop('A done'), hh.pipe);
    const b = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'rewake'], B.stop('B done'), hh.pipe);
    await waitFor(() => hh.daemon.openWaits().filter((w) => w.answerable).length === 2);
    let aDone = false;
    void a.then(() => (aDone = true));
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], B.prompt('back to B'), hh.pipe);
    expect(await b).toMatchObject({ code: 0, stdout: '', stderr: '' });
    await sleep(100);
    expect(aDone).toBe(false);
    expect(hh.daemon.openWaits().filter((w) => w.answerable)).toHaveLength(1);
    await hh.daemon.stop(); // shutdown lets the last one go
    expect(await a).toMatchObject({ code: 0, stdout: '' });
  });

  it('share_at_desk off: away turns on by itself after away_after_minutes without a desk prompt, and syncs once', async () => {
    let now = Date.now();
    h = await startHarness({ clock: () => now, config: { share_at_desk: false } });
    const hh = h;
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('start'), hh.pipe);
    now += 2 * 60_000;
    await sleep(80);
    expect(((await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as unknown as { away: boolean }).away).toBe(false);
    expect(hh.cloud.syncs).toHaveLength(0);
    now += 61_000;
    await waitFor(() => hh.cloud.syncs.length > 0, 3000, 'the away sync');
    const status = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as unknown as { away: boolean; away_reason: string };
    expect(status).toMatchObject({ away: true, away_reason: 'idle' });
    expect(hh.cloud.lastSync!.away).toBe(true);
    // Away now: a stop is held and the phone sees it.
    const held = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('Need anything else?'), hh.pipe);
    await waitFor(() => hh.cloudWait('stop'));
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('back'), hh.pipe);
    expect(await held).toMatchObject({ code: 0, stdout: '' });
  });

  it('polls for replies only while away with an answerable wait, and stops after max_listen_minutes', async () => {
    let now = Date.now();
    h = await startHarness({ clock: () => now, config: { max_listen_minutes: 1 } });
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    await sleep(150);
    expect(hh.cloud.replyPolls).toBe(0); // away, but nothing to answer
    const req = hookRequest(hh.pipe, { t: 'hook', adapter: 'claude-code', event: 'Stop', mode: 'block', payload: A.stop('x') });
    await waitFor(() => hh.cloud.replyPolls > 2, 3000, 'polling');
    expect(hh.daemon.listening).toBe(true);
    now += 61_000;
    await waitFor(() => !hh.daemon.listening, 3000, 'listening to stop');
    const polls = hh.cloud.replyPolls;
    await sleep(200);
    expect(hh.cloud.replyPolls).toBeLessThanOrEqual(polls + 1);
    req.close();
  });

  it('hold timeout: the hook gets pass before the tool would give up, and the stop stays visible', async () => {
    h = await startHarness({ config: { hold_timeouts: { stop_seconds: 0.4, permission_seconds: 0.4, question_seconds: 0.4 } } });
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const r = await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('x'), hh.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(hh.daemon.openWaits()).toEqual([expect.objectContaining({ kind: 'stop', answerable: false })]);
  });

  it('a hook process killed mid-wait withdraws its wait', async () => {
    h = await startHarness();
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    let kill: () => void = () => undefined;
    const run = runHook(CLAUDE_HOOK, ['PermissionRequest'], A.permission, hh.pipe, (k) => (kill = k));
    await waitFor(() => hh.daemon.openWaits().find((w) => w.answerable));
    kill();
    await run;
    await waitFor(() => hh.daemon.openWaits().length === 0, 3000, 'the wait to be withdrawn');
    await waitFor(() => hh.cloud.lastSync && hh.cloud.lastSync.waits.length === 0);
  });

  it('session end closes the session and its waits', async () => {
    h = await startHarness();
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const held = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('x'), hh.pipe);
    await waitFor(() => hh.daemon.openWaits().find((w) => w.answerable));
    const e = await runHook(CLAUDE_HOOK, ['SessionEnd'], A.sessionEnd, hh.pipe);
    expect(e.code).toBe(0);
    expect(e.ms).toBeLessThan(1500);
    expect(await held).toMatchObject({ code: 0, stdout: '' });
    expect(hh.daemon.openWaits()).toHaveLength(0);
    const s = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as unknown as { sessions: { status: string }[] };
    expect(s.sessions[0]!.status).toBe('DONE');
  });
});

describe('sessions and the sync block', () => {
  it('registers sessions with a stable id, a slug from the folder and a scrubbed title from the first prompt', async () => {
    h = await startHarness();
    const hh = h;
    await runHook(CLAUDE_HOOK, ['SessionStart'], A.sessionStart, hh.pipe);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('Deploy with key AKIAIOSFODNN7EXAMPLE please\nsecond line'), hh.pipe);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('Now something else'), hh.pipe);
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    const s = hh.cloud.lastSync!.sessions;
    expect(s).toHaveLength(1);
    expect(s[0]!.project_slug).toBe('alpha');
    expect(s[0]!.title).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(s[0]!.title).toContain('[REDACTED');
    expect(s[0]!.title).not.toContain('second line');
    expect(s[0]!.status).toBe('WORKING');
    const id = s[0]!.session_id;
    // Restart: same tool session maps to the same id.
    await hh.daemon.stop();
    const d2 = new Daemon({ home: hh.home, pipe: hh.pipe, tickMs: 20, syncDebounceMs: 5 });
    await d2.start();
    await hookRequest(hh.pipe, { t: 'hook', adapter: 'claude-code', event: 'UserPromptSubmit', payload: A.prompt('again') }).result;
    expect(d2.buildSyncRequest(false).sessions[0]!.session_id).toBe(id);
    await d2.stop();
  });

  it('scrubs secrets out of what the agent said before it leaves the PC, and counts them', async () => {
    h = await startHarness();
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const msg = 'Set GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789 and AWS AKIAIOSFODNN7EXAMPLE. Continue?';
    const req = hookRequest(hh.pipe, { t: 'hook', adapter: 'claude-code', event: 'Stop', mode: 'block', payload: A.stop(msg) });
    const w = await waitFor(() => hh.cloudWait('stop'));
    expect(w.assistant_excerpt).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(w.assistant_excerpt).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(w.redactions.length).toBeGreaterThanOrEqual(2);
    req.close();
  });

  it('UserPromptSubmit answers from the local cache: rules every turn, [NEW] once, decisions once, other projects never', async () => {
    h = await startHarness();
    const hh = h;
    hh.cloud.rules = [
      { rule_id: 'g1', project_slug: null, body: 'Use British spelling.', priority: 1, enabled: true },
      { rule_id: 'p1', project_slug: 'alpha', body: 'Never touch the billing schema.', priority: 5, enabled: true },
      { rule_id: 'p2', project_slug: 'beta', body: 'Beta-only rule.', priority: 5, enabled: true },
      { rule_id: 'off', project_slug: null, body: 'Disabled rule.', priority: 9, enabled: false },
    ];
    hh.cloud.events = [
      { event_seq: 1, decision_id: 'd1', project_slug: 'alpha', event_type: 'APPROVED', summary: 'Use pnpm', created_at: 1 },
      { event_seq: 2, decision_id: 'd2', project_slug: 'beta', event_type: 'APPROVED', summary: 'Beta decision', created_at: 2 },
    ];
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    const ask = async (): Promise<string | null> => {
      const started = Date.now();
      const r = await hookRequest(hh.pipe, { t: 'hook', adapter: 'claude-code', event: 'UserPromptSubmit', payload: A.prompt('go') }).result;
      expect(Date.now() - started).toBeLessThan(300);
      return r?.action === 'context' ? r.text : null;
    };
    const first = (await ask())!;
    expect(first).toContain('RULE [NEW]: "Never touch the billing schema."');
    expect(first).toContain('RULE [NEW]: "Use British spelling."');
    expect(first).toContain('DECISION: "Use pnpm"');
    expect(first).not.toContain('Beta');
    expect(first).not.toContain('Disabled rule');
    const second = (await ask())!;
    expect(second).toContain('RULE: "Never touch the billing schema."');
    expect(second).not.toContain('[NEW]');
    expect(second).not.toContain('Use pnpm');
  });

  it('a project with nothing to say gets no block at all', async () => {
    h = await startHarness();
    const r = await hookRequest(h.pipe, { t: 'hook', adapter: 'claude-code', event: 'UserPromptSubmit', payload: A.prompt('go') }).result;
    expect(r).toEqual({ t: 'result', action: 'pass' });
  });
});

describe('state files', () => {
  it('a corrupt trusted-phones file trusts nobody', async () => {
    h = await startHarness();
    await h.daemon.stop();
    fs.writeFileSync(path.join(h.home, 'trusted-phones.json'), '{ not json');
    const d = new Daemon({ home: h.home, pipe: h.pipe, tickMs: 20, syncDebounceMs: 5 });
    await d.start();
    await d.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    // Nobody trusted, so nothing is held: the agent is not kept waiting for a reply that cannot come.
    const r = await hookRequest(h.pipe, { t: 'hook', adapter: 'claude-code', event: 'Stop', mode: 'block', payload: A.stop('x') }).result;
    expect(r).toEqual({ t: 'result', action: 'pass' });
    const w = d.openWaits()[0]!;
    const env = h.phone.envelope({ ...w, pc_device_id: h.cloud.pcDeviceId }, 'reply', { text: 'x' });
    await d.processReplies([await h.phone.sign(env)]);
    expect(d.buildSyncRequest(true).acks).toContainEqual({ reply_id: env.reply_id, result: 'rejected', reason: 'unknown_device' });
    await d.stop();
  });

  it('away but not paired: nothing is held', async () => {
    h = await startHarness({ paired: false });
    await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const started = Date.now();
    const r = await runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], A.stop('x?'), h.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(Date.now() - started).toBeLessThan(2000);
    const p = await runHook(CLAUDE_HOOK, ['PermissionRequest'], A.permission, h.pipe);
    expect(p).toMatchObject({ code: 0, stdout: '' });
    expect(h.daemon.openWaits().every((w) => !w.answerable)).toBe(true);
  });

  it('credentials are written owner-only where the platform allows it', () => {
    const home = tempDir();
    saveCredentials(home, { server_url: 'https://x.example', token: 'dlm_pc_x', pc_device_id: 'p', paired_at: 1 });
    const st = fs.statSync(path.join(home, 'credentials.json'));
    if (process.platform !== 'win32') expect(st.mode & 0o077).toBe(0);
    expect(fs.readdirSync(home).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
});

describe('forgetting sessions', () => {
  /** "alpha:IDLE", "beta:WORKING": the project each test session runs in, and its status. */
  const sessions = async (hh: Harness): Promise<string[]> =>
    ((await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as unknown as { sessions: { project: string; status: string }[] }).sessions
      .map((s) => `${s.project}:${s.status}`)
      .sort();
  const until = async (hh: Harness, ok: (now: string[]) => boolean, label: string): Promise<string[]> => {
    for (let i = 0; i < 150; i++) {
      const now = await sessions(hh);
      if (ok(now)) return now;
      await sleep(20);
    }
    throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(await sessions(hh))}`);
  };

  it('a stopped session nothing is holding open is forgotten after a day; a working one is not', async () => {
    // What the owner saw on December 20: a conversation closed in VS Code the night before, still listed as Idle.
    let now = Date.now();
    h = await startHarness({ clock: () => now });
    const hh = h;
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], B.prompt('still going'), hh.pipe);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('do a thing'), hh.pipe);
    // The session stops and sits at its prompt with no hook holding it; then the conversation is closed and nothing says so.
    const idle = { ...A.prompt(''), hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' };
    await runHook(CLAUDE_HOOK, ['Notification'], idle, hh.pipe);
    await until(hh, (x) => x.includes('alpha:IDLE') && hh.daemon.openWaits().length === 0, 'the session to go idle');

    now += 23 * 3600_000;
    await sleep(120);
    expect(await sessions(hh)).toEqual(['alpha:IDLE', 'beta:WORKING']);

    now += 2 * 3600_000;
    expect(await until(hh, (x) => !x.some((s) => s.startsWith('alpha:')), 'the idle session to be forgotten')).toEqual(['beta:WORKING']);
  });

  it('a stopped session a hook is still holding open is kept, however old', async () => {
    let now = Date.now();
    h = await startHarness({ clock: () => now, config: { max_listen_minutes: 100000 } });
    const hh = h;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const held = hookRequest(hh.pipe, { t: 'hook', adapter: 'claude-code', event: 'Stop', mode: 'block', payload: A.stop('Anything else?') });
    await waitFor(() => hh.daemon.openWaits().length === 1, 3000, 'the stop to be held');
    now += 30 * 3600_000;
    await sleep(150);
    expect(hh.daemon.openWaits()).toHaveLength(1);
    expect((await sessions(hh)).some((s) => s.startsWith('alpha:'))).toBe(true);
    held.close();
  });
});
