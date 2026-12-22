/**
 * Google Antigravity, with a stand-in for the tool. Antigravity itself is not started: this test
 * does what its docs say it does with a hook, which is to run the stored command through cmd.exe
 * with a JSON payload on stdin and read JSON from stdout. Everything else is real: the installer
 * (through the companion's command line), the wrapper files it writes, cmd.exe, the hook, the
 * companion, the API, the web app and a Chrome that signs the answer.
 *
 * How Antigravity calls cmd.exe is not documented, so each stop is run both ways seen in practice:
 *   node-shell  cmd.exe /d /s /c "<command>"   (Node's spawn(command, { shell: true }))
 *   plain       cmd.exe /c <command>            (the string passed as it is)
 *
 * The hooks file, the Claude Code settings file and the companion's state folder are all temporary.
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/antigravity.test.ts`.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';
import { openSession, startStack, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1' && process.platform === 'win32';
const COMSPEC = process.env.ComSpec || 'C:\\Windows\\System32\\cmd.exe';

type Shape = 'node-shell' | 'plain';

let s: Stack;
let tmp: string;
let hooksFile: string;
let settingsFile: string;
let stored: { SessionStart: string; Stop: string };
let wrappers: string[] = [];
const started: number[] = [];

interface Run {
  done: Promise<{ code: number | null; out: string; err: string }>;
  finished: () => boolean;
}

/** Runs a command exactly as the hooks file stores it, through the real cmd.exe, payload on stdin. */
function runStored(shape: Shape, command: string, payload: object): Run {
  const line = shape === 'node-shell' ? `/d /s /c "${command}"` : `/c ${command}`;
  const child = spawn(COMSPEC, [line], {
    windowsVerbatimArguments: true,
    windowsHide: true,
    env: { ...process.env, DASHLAMP_HOME: s.home, DASHLAMP_PIPE: '' },
  });
  if (child.pid) started.push(child.pid);
  let out = '';
  let err = '';
  let finished = false;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d: string) => (out += d));
  child.stderr.on('data', (d: string) => (err += d));
  const done = new Promise<{ code: number | null; out: string; err: string }>((resolve) =>
    child.on('close', (code) => {
      finished = true;
      resolve({ code, out, err });
    }),
  );
  child.stdin.end(JSON.stringify(payload));
  return { done, finished: () => finished };
}

/** A Stop payload with the fields and camelCase names the Antigravity hooks page documents. */
function stopPayload(marker: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId: `ag-${marker.toLowerCase()}`,
    workspacePaths: [`C:\\work\\${marker}`],
    transcriptPath: `C:\\Users\\Tester\\.gemini\\antigravity\\brain\\${marker}.jsonl`,
    artifactDirectoryPath: `C:\\Users\\Tester\\.gemini\\antigravity\\brain\\${marker}`,
    modelName: 'gemini-3-pro',
    lastUserInput: `${marker}: build the settings page`,
    hookEventName: 'Stop',
    cwd: `C:\\work\\${marker}`,
    executionNum: 0,
    terminationReason: 'NO_TOOL_CALL',
    fullyIdle: true,
    continuationActive: false,
    ...over,
  };
}

const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, sleep(ms).then(() => null)]);

/** What each step saw, printed so a run shows its evidence, not only a pass count. */
const show = (label: string, v: unknown): void => console.log(`[antigravity e2e] ${label}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);

/** How many stops the companion is holding for a phone right now (from `dashlamp status`). */
const held = (): number => Number(s.cli('status').match(/Waiting: (\d+) answerable/)?.[1] ?? 0);

/** Answers the session whose title holds `marker` from the browser, with a typed reply. */
async function answerInBrowser(marker: string, text: string): Promise<void> {
  await until(() => held() === 1, `the stop of ${marker} to be held for the phone`, 30_000);
  await openSession(s.page, marker);
  const box = s.page.getByLabel('Your reply');
  await box.waitFor({ timeout: 60_000 });
  // Antigravity's stop carries no last message: the page says so in words, not an empty card.
  expect(await s.page.locator('body').innerText()).toContain('did not get the text of its last message');
  await box.fill(text);
  await s.page.getByRole('button', { name: 'Sign and send' }).first().click();
}

function expectContinue(r: { code: number | null; out: string; err: string } | null, text: string): void {
  expect(r, 'the hook did not end within 60 s of the answer').not.toBeNull();
  show('hook exit code and stdout', { code: r!.code, stdout: r!.out });
  expect(r!.code, r!.err).toBe(0);
  const printed = JSON.parse(r!.out) as Record<string, unknown>;
  expect(Object.keys(printed)).toEqual(['decision', 'reason']);
  expect(printed.decision).toBe('continue');
  expect(printed.reason).toMatch(/^Reply from /);
  expect(printed.reason).toContain(text);
}

describe.skipIf(!ON)('Antigravity: the installed command, run by the real cmd.exe, answered from the browser', () => {
  beforeAll(async () => {
    s = await startStack();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-ag-e2e-'));
    hooksFile = path.join(tmp, 'gemini', 'config', 'hooks.json');
    settingsFile = path.join(tmp, 'claude', 'settings.json');
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  });

  afterAll(async () => {
    try {
      // Only what this file started: the cmd.exe processes and anything under them.
      for (const pid of started) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      if (hooksFile && fs.existsSync(hooksFile)) s?.cli('uninstall-hooks', '--antigravity', '--hooks-file', hooksFile, '--settings-file', settingsFile, '--home', s.home);
    } finally {
      await s?.stop();
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        /* a handle may linger on Windows */
      }
    }
  });

  it('1. dashlamp install-hooks --antigravity stores one wrapper path per event in a temp hooks file', () => {
    const out = s.cli('install-hooks', '--antigravity', '--hooks-file', hooksFile, '--settings-file', settingsFile, '--home', s.home);
    expect(out).toContain(`Antigravity hooks installed in ${hooksFile}`);
    const entry = (JSON.parse(fs.readFileSync(hooksFile, 'utf8')) as { dashlamp: Record<string, { command: string; timeout: number }[]> }).dashlamp;
    stored = { SessionStart: entry.SessionStart![0]!.command, Stop: entry.Stop![0]!.command };
    show('stored Stop command', stored.Stop);
    show('Stop wrapper text', fs.readFileSync(stored.Stop.replace(/^"|"$/g, ''), 'utf8').split('\r\n').filter(Boolean).join(' | '));
    expect(entry.Stop![0]!.timeout).toBe(3600);
    for (const [event, command] of Object.entries(stored)) {
      // Exactly one path: bare, or in one pair of quotes. Nothing else for cmd.exe to read.
      expect(command, event).toMatch(new RegExp(`^"?[A-Za-z]:\\\\[^"]*\\\\dashlamp-antigravity-${event.toLowerCase()}-[0-9a-f]{8}\\.cmd"?$`));
      const file = command.replace(/^"|"$/g, '');
      expect(fs.existsSync(file), file).toBe(true);
      wrappers.push(file);
    }
    expect(out).toContain('Antigravity runs them through these files');
    // Installing again changes nothing.
    const before = fs.readFileSync(hooksFile, 'utf8');
    expect(s.cli('install-hooks', '--antigravity', '--hooks-file', hooksFile, '--settings-file', settingsFile, '--home', s.home)).toContain('Antigravity hooks already up to date');
    expect(fs.readFileSync(hooksFile, 'utf8')).toBe(before);
    // The person is away, so a stop is held for the phone.
    expect(s.cli('away', 'on')).toMatch(/Away/);
  });

  for (const [n, shape] of [
    ['2', 'node-shell'],
    ['3', 'plain'],
  ] as const) {
    it(`${n}. ${shape}: SessionStart then Stop through cmd.exe; the stop reaches the queue, the browser answers, the hook prints continue`, async () => {
      const marker = `AGSTOP-${shape === 'node-shell' ? 'A' : 'B'}${String(Date.now()).slice(-5)}`;
      const begin = await within(runStored(shape, stored.SessionStart, { ...stopPayload(marker), hookEventName: 'SessionStart' }).done, 20_000);
      expect(begin).toMatchObject({ code: 0, out: '' });

      const stop = runStored(shape, stored.Stop, stopPayload(marker));
      const text = `Carry on with ${marker} & say "done" when 100% finished.`;
      show(`${shape}: cmd.exe line`, shape === 'node-shell' ? `cmd.exe /d /s /c "${stored.Stop}"` : `cmd.exe /c ${stored.Stop}`);
      await answerInBrowser(marker, text);
      show(`${shape}: answered in the browser`, `session ${marker}, reply ${JSON.stringify(text)}`);
      expectContinue(await within(stop.done, 60_000), text);
    });
  }

  it('4. the agent stops again after the reply (continuationActive: true): offered again and answered again', async () => {
    const marker = `AGCONT-${String(Date.now()).slice(-5)}`;
    const first = runStored('plain', stored.Stop, stopPayload(marker));
    await answerInBrowser(marker, 'First reply.');
    expectContinue(await within(first.done, 60_000), 'First reply.');

    // The worst case, made to happen every time: the server hears that the first reply was
    // delivered only after the agent has already asked again. On a busy PC this happened by
    // itself in 3 of 7 full runs on December 20, and the page then kept the new question locked
    // behind the old "Delivered" card. Here every queue answer the page gets has its delivered
    // replies stamped 5 seconds later than the server recorded them.
    const pattern = '**/api/v1/me/queue';
    let late = 0;
    await s.page.route(pattern, async (route) => {
      const response = await route.fetch();
      const body = (await response.json().catch(() => null)) as { replies?: { status: string; settled_at: number | null }[] } | null;
      if (!body?.replies) return route.fulfill({ response }).catch(() => {});
      for (const r of body.replies) {
        if (r.status === 'delivered' && r.settled_at !== null) {
          r.settled_at += 5;
          late++;
        }
      }
      await route.fulfill({ response, json: body }).catch(() => {});
    });

    const again = runStored('plain', stored.Stop, stopPayload(marker, { continuationActive: true, executionNum: 1 }));
    await until(() => held() === 1, 'the continuation stop to be held for the phone', 30_000);
    try {
      await answerInBrowser(marker, 'Second reply.');
    } catch (e) {
      // This step failed twice on December 20 in a way that could not be reproduced on demand
      // (the reply box for the second stop did not appear). Set DASHLAMP_E2E_DUMP to a file path
      // to have the next failure leave what the page, the server and the PC each knew.
      await s.page.unroute(pattern).catch(() => {});
      const out = process.env.DASHLAMP_E2E_DUMP;
      if (!out) throw e;
      const fsx = await import('node:fs');
      const dump: Record<string, unknown> = { error: String(e).slice(0, 200), url: s.page.url() };
      dump.pageText = (await s.page.locator('body').innerText().catch((x: Error) => 'ERR ' + x.message)).slice(0, 1500);
      await s.page.screenshot({ path: out + '.png', fullPage: true }).catch(() => {});
      dump.queue = await s.page.evaluate(async () => {
        const r = await fetch('/api/v1/me/queue', { headers: { 'x-dashlamp-page': '2' } });
        const q = await r.json();
        const c = q.mark_key ? await (await fetch('/api/v1/mark/' + q.mark_key, { credentials: 'omit', cache: 'no-store' })).json() : null;
        return { status: r.status, mark: q.mark, cached: c, sessions: (q.sessions ?? []).map((x: any) => [x.session_id.slice(0, 6), x.status, x.title.slice(0, 30)]), waits: (q.waits ?? []).map((w: any) => [w.session_id.slice(0, 6), w.kind, w.answerable]), pcs: (q.pcs ?? []).map((p: any) => [p.name, p.reach]) };
      }).catch((x: Error) => 'ERR ' + x.message);
      dump.stats = await (await fetch('http://localhost:3211/dev/stats')).text();
      dump.status = s.cli('status');
      dump.log = fsx.readFileSync(s.home + '/companion.log', 'utf8').split('\n').filter((l) => l && !l.includes('"synced"')).slice(-25).map((l) => l.replace(/"(wait_event_id|session_id|reply_id|device_id|pc_device_id)":"[^"]*",?/g, '').slice(0, 200));
      fsx.writeFileSync(out, JSON.stringify(dump, null, 1));
      throw e;
    }
    await s.page.unroute(pattern).catch(() => {});
    show('queue answers given a late "delivered" stamp', late);
    expect(late, 'the late stamp was never applied, so this step did not test what it says').toBeGreaterThan(0);
    expectContinue(await within(again.done, 60_000), 'Second reply.');
  });

  it('5. fullyIdle: false (background work still running): not held even though away is on', async () => {
    const marker = `AGBUSY-${String(Date.now()).slice(-5)}`;
    const t0 = Date.now();
    const r = await within(runStored('node-shell', stored.Stop, stopPayload(marker, { fullyIdle: false })).done, 20_000);
    show('fullyIdle false', { code: r?.code, stdout: r?.out, ms: Date.now() - t0 });
    expect(r).toMatchObject({ code: 0, out: '' });
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(s.cli('status')).toContain(marker); // the companion saw it
    expect(held()).toBe(0); // and did not offer it
  });

  it('6. nobody answers and the companion is stopped: the hook ends with no output, so the agent stops (fail open)', async () => {
    const marker = `AGOPEN-${String(Date.now()).slice(-5)}`;
    const waiting = runStored('plain', stored.Stop, stopPayload(marker));
    await until(() => s.cli('status').includes(marker) && held() === 1, 'the companion to hold the stop', 30_000);
    await sleep(1000);
    expect(waiting.finished()).toBe(false); // it is waiting for a person
    const stoppedAt = Date.now();
    await s.stopCompanion();
    const r = await within(waiting.done, 20_000);
    show('held stop after the companion was stopped', { code: r?.code, stdout: r?.out, ms_after_stop: Date.now() - stoppedAt });
    expect(r, 'the hook kept waiting after the companion stopped').not.toBeNull();
    expect(r).toMatchObject({ code: 0, out: '' });

    // With no companion at all, a new stop ends at once, both ways.
    for (const shape of ['node-shell', 'plain'] as const) {
      const t0 = Date.now();
      const quick = await within(runStored(shape, stored.Stop, stopPayload(`${marker}X`)).done, 20_000);
      show(`${shape}: no companion running`, { code: quick?.code, stdout: quick?.out, ms: Date.now() - t0 });
      expect(quick, shape).toMatchObject({ code: 0, out: '' });
      expect(Date.now() - t0, shape).toBeLessThan(5000);
    }
  });

  it('7. dashlamp uninstall-hooks --antigravity removes the entry and the wrapper files', () => {
    const out = s.cli('uninstall-hooks', '--antigravity', '--hooks-file', hooksFile, '--settings-file', settingsFile, '--home', s.home);
    expect(out).toContain(`Removed the DashLamp entry from ${hooksFile}`);
    expect(JSON.parse(fs.readFileSync(hooksFile, 'utf8'))).toEqual({});
    for (const w of wrappers) expect(fs.existsSync(w), w).toBe(false);
    show('after uninstall', { hooksFile: fs.readFileSync(hooksFile, 'utf8').trim(), wrappersLeft: wrappers.filter((w) => fs.existsSync(w)) });
    wrappers = [];
  });
});
