// One conformance suite for the three listener implementations (listener/PROTOCOL.md): the Node
// script everywhere, the POSIX sh script where sh is available (natively, or through WSL on
// Windows), and the C# program on Windows (compiled here with the compiler that ships with Windows).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { tempDir } from './helpers.mjs';

const dir = fileURLToPath(new URL('../listener/', import.meta.url));
const SID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ME_WIN = process.platform === 'win32';

/** Windows path -> the path WSL sees. */
const wslPath = (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/mnt/${d.toLowerCase()}`).replace(/\\/g, '/');

function wslHasSh() {
  if (!ME_WIN) return false;
  try {
    return spawnSync('wsl.exe', ['-e', 'sh', '-c', 'command -v dd od find touch ps sed >/dev/null && echo yes'], { encoding: 'utf8', timeout: 60_000 }).stdout.replace(/\0/g, '').includes('yes');
  } catch {
    return false;
  }
}

const builds = [];
const compiled = (() => {
  if (!ME_WIN) return null;
  const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(csc)) return null;
  const out = path.join(tempDir('dl-csc-'), 'listener.exe');
  builds.push(path.dirname(out));
  try {
    execFileSync(csc, ['/nologo', '/optimize+', '/target:winexe', `/out:${out}`, path.join(dir, 'Listener.cs')], { stdio: 'pipe' });
    return out;
  } catch {
    return null;
  }
})();

/** [name, how to start it for a given home (a path as the host sees it)]. */
const impls = [
  ['node', (home) => ['node', [path.join(dir, 'listener.mjs'), home]]],
  ...(compiled ? [['csharp', (home) => [compiled, [home]]]] : []),
  ...(!ME_WIN || wslHasSh()
    ? [['sh', (home) => (ME_WIN ? ['wsl.exe', ['-e', 'sh', wslPath(path.join(dir, 'listener.sh')), wslPath(home)]] : ['sh', [path.join(dir, 'listener.sh'), home]])]]
    : []),
];

const homes = [];
const live = new Set();
afterAll(() => {
  for (const p of live) p.kill();
  for (const d of [...homes, ...builds]) fs.rmSync(d, { recursive: true, force: true });
});

function run(start, home, hookJson, attended = '1') {
  const [cmd, args] = start(home);
  const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: attended, WSLENV: 'CLAUDE_CODE_SESSION_ATTENDED' } });
  live.add(p);
  const err = [];
  p.stderr.on('data', (c) => err.push(c));
  p.stdin.end(hookJson ?? JSON.stringify({ session_id: SID, hook_event_name: 'SessionStart' }));
  const done = new Promise((resolve) => p.on('exit', (code) => resolve({ code, stderr: Buffer.concat(err) })));
  return { p, done };
}
const reg = (home, sid = SID) => path.join(home, 'listeners', `${sid}.json`);
const waitFor = async (f, ms = 30_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out');
};
const newHome = () => {
  const h = tempDir('dl-home-');
  homes.push(h);
  return h;
};
const registration = (home, sid = SID) => JSON.parse(fs.readFileSync(reg(home, sid), 'utf8'));
function deliver(home, slot, bytes, sid = SID) {
  const box = path.join(home, 'inbox', sid);
  fs.writeFileSync(path.join(box, `${slot}.tmp`), bytes);
  fs.renameSync(path.join(box, `${slot}.tmp`), path.join(box, `${slot}.txt`));
}

describe.each(impls)('listener conformance: %s', (_name, start) => {
  it('exits 0 at once for a missing home, a bad session id or no session id, and writes nothing', async () => {
    const gone = path.join(os.tmpdir(), `dl-nohome-${process.pid}`);
    expect((await run(start, gone).done).code).toBe(0);
    const home = newHome();
    for (const bad of ['../../evil', 'a/b', 'g'.repeat(10), 'a'.repeat(65), '', 'x y']) {
      expect((await run(start, home, JSON.stringify({ session_id: bad })).done).code, bad).toBe(0);
    }
    expect((await run(start, home, '{}').done).code).toBe(0);
    expect((await run(start, home, 'not json').done).code).toBe(0);
    expect(fs.existsSync(path.join(home, 'listeners')) ? fs.readdirSync(path.join(home, 'listeners')) : []).toEqual([]);
    expect(fs.existsSync(path.join(home, 'evil'))).toBe(false);
  }, 120_000);

  it('registers a fresh 128-bit slot, and a second listener for a live session exits 0 at once', async () => {
    const home = newHome();
    const a = run(start, home);
    await waitFor(() => fs.existsSync(reg(home)));
    const r = registration(home);
    expect(r.slot).toMatch(/^[0-9a-f]{32}$/);
    expect(Number.isInteger(r.pid)).toBe(true);
    expect(Math.abs(r.at - Date.now() / 1000)).toBeLessThan(120);
    expect((await run(start, home).done).code).toBe(0);
    expect(registration(home).slot).toBe(r.slot); // the first one still owns it
    a.p.kill();
  }, 120_000);

  it('delivers text exactly (multi-line, quotes, non-ASCII, shell and JSON lookalikes), then removes the file and its registration', async () => {
    const home = newHome();
    const a = run(start, home);
    await waitFor(() => fs.existsSync(reg(home)));
    const { slot } = registration(home);
    const text = 'line one\nline "two" \'q\'\n$(rm -rf /) `id` ; & | > x\n{"a":[1,2],"b":"\\n"}\nh\u00e9llo \u2713 \ud83d\ude80\n';
    deliver(home, slot, text);
    const out = await a.done;
    expect(out.code).toBe(2);
    expect(out.stderr.toString('utf8')).toBe(text);
    expect(fs.existsSync(path.join(home, 'inbox', SID, `${slot}.txt`))).toBe(false);
    expect(fs.existsSync(reg(home))).toBe(false);
  }, 120_000);

  it('reads at most 64 KB of a delivery', async () => {
    const home = newHome();
    const a = run(start, home);
    await waitFor(() => fs.existsSync(reg(home)));
    deliver(home, registration(home).slot, 'x'.repeat(70_000));
    const out = await a.done;
    expect(out.code).toBe(2);
    expect(out.stderr.length).toBe(65_536);
  }, 120_000);

  it('exits 0 when another listener replaces its registration, and when the home folder disappears', async () => {
    const home = newHome();
    const a = run(start, home);
    await waitFor(() => fs.existsSync(reg(home)));
    fs.writeFileSync(`${reg(home)}.x`, JSON.stringify({ pid: process.pid, start: '', slot: 'f'.repeat(32), at: Math.floor(Date.now() / 1000) }));
    fs.renameSync(`${reg(home)}.x`, reg(home));
    expect((await a.done).code).toBe(0);

    const home2 = newHome();
    const b = run(start, home2);
    await waitFor(() => fs.existsSync(reg(home2)));
    fs.rmSync(home2, { recursive: true, force: true });
    expect((await b.done).code).toBe(0);
  }, 120_000);

  it('takes over a registration whose process is gone or whose heartbeat is stale', async () => {
    const home = newHome();
    fs.mkdirSync(path.join(home, 'listeners'), { recursive: true });
    // A process id that is not running (very large), fresh file.
    fs.writeFileSync(reg(home), JSON.stringify({ pid: 2_000_000_000, start: '1', slot: 'a'.repeat(32), at: Math.floor(Date.now() / 1000) }));
    const a = run(start, home);
    await waitFor(() => registration(home).slot !== 'a'.repeat(32));
    a.p.kill();
    // This test process is alive, but the file is stale: still taken over.
    const stale = newHome();
    fs.mkdirSync(path.join(stale, 'listeners'), { recursive: true });
    fs.writeFileSync(reg(stale), JSON.stringify({ pid: process.pid, start: '1', slot: 'b'.repeat(32), at: 1 }));
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(reg(stale), old, old);
    const b = run(start, stale);
    await waitFor(() => registration(stale).slot !== 'b'.repeat(32));
    b.p.kill();
  }, 120_000);

  it('writes its registration again if it is deleted, and answers a delivery for its own slot only', async () => {
    const home = newHome();
    const a = run(start, home);
    await waitFor(() => fs.existsSync(reg(home)));
    const { slot } = registration(home);
    fs.rmSync(reg(home));
    await waitFor(() => fs.existsSync(reg(home)));
    expect(registration(home).slot).toBe(slot);
    deliver(home, 'e'.repeat(32), 'for another slot');
    await new Promise((r) => setTimeout(r, 2500));
    expect(a.p.exitCode).toBeNull();
    deliver(home, slot, 'mine');
    expect((await a.done).stderr.toString()).toBe('mine');
  }, 120_000);
});

describe.each(impls)('%s listener, a run with nobody at it', (_name, start) => {
  it('exits 0 at once and registers nothing', async () => {
    const home = newHome();
    const { done } = run(start, home, undefined, '0');
    expect((await done).code).toBe(0);
    expect(fs.existsSync(reg(home))).toBe(false);
  }, 30_000);
});
