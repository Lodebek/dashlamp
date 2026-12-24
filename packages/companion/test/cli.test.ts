import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/commands.js';
import { checkServerUrl, loadConfig } from '../src/config.js';
import { PollingReplyChannel } from '../src/channel.js';
import { ensurePipePath, pipePath, readPipeName } from '../src/paths.js';
import { cleanupTemps, sleep, startHarness, tempDir, testPipe, waitFor, type Harness } from './helpers/harness.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

function io(env: NodeJS.ProcessEnv = {}): { lines: string[]; io: Parameters<typeof runCli>[1] } {
  const lines: string[] = [];
  return { lines, io: { out: (l) => lines.push(l), err: (l) => lines.push(l), env } };
}

describe('cli: hooks', () => {
  it('install-hooks writes the given settings file with the chosen strategy and remembers it', async () => {
    const home = tempDir();
    const settings = path.join(tempDir(), 'settings.json');
    const o = io();
    expect(await runCli(['install-hooks', '--settings-file', settings, '--strategy', 'rewake', '--home', home], o.io)).toBe(0);
    const s = JSON.parse(fs.readFileSync(settings, 'utf8'));
    const stop = s.hooks.Stop.flatMap((g: { hooks: unknown[] }) => g.hooks) as { args: string[]; asyncRewake?: boolean; timeout: number }[];
    // The Stop hook only reports; the standing listener is what wakes the session.
    expect(stop[0]!.args[0]).toMatch(/adapter-claude-code\/hook\.mjs$/);
    expect(stop[0]!.args).toContain('listen');
    expect(stop.filter((x) => x.asyncRewake)).toHaveLength(1);
    expect(stop.find((x) => x.asyncRewake)!.timeout).toBe(604800);
    expect(loadConfig(home).config.stop_strategy).toBe('rewake');
    expect(o.lines.join('\n')).toContain('installed');
  });

  it('install and uninstall Antigravity alongside, each in its own file', async () => {
    const home = tempDir();
    const dir = tempDir();
    const settings = path.join(dir, 'settings.json');
    const hooks = path.join(dir, 'hooks.json');
    const args = ['--settings-file', settings, '--antigravity', '--hooks-file', hooks, '--home', home];
    expect(await runCli(['install-hooks', ...args], io().io)).toBe(0);
    expect(JSON.parse(fs.readFileSync(hooks, 'utf8')).dashlamp.Stop).toHaveLength(1);
    expect(await runCli(['uninstall-hooks', ...args], io().io)).toBe(0);
    expect(JSON.parse(fs.readFileSync(hooks, 'utf8'))).toEqual({});
    expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual({});
  });

  it('refuses a malformed settings file and leaves it alone', async () => {
    const settings = path.join(tempDir(), 'settings.json');
    fs.writeFileSync(settings, '{ "hooks": ');
    const o = io();
    expect(await runCli(['install-hooks', '--settings-file', settings, '--home', tempDir()], o.io)).toBe(1);
    expect(fs.readFileSync(settings, 'utf8')).toBe('{ "hooks": ');
    expect(o.lines.join('\n')).toMatch(/not valid JSON/);
  });

  it('refuses an unknown strategy', async () => {
    const o = io();
    expect(await runCli(['install-hooks', '--strategy', 'sometimes', '--settings-file', path.join(tempDir(), 's.json'), '--home', tempDir()], o.io)).toBe(1);
  });
});

describe('the local pipe name', () => {
  it('is chosen at random on first start, stored owner-only, and kept', () => {
    const a = tempDir();
    const b = tempDir();
    expect(pipePath({ DASHLAMP_HOME: a }, 'win32')).toBeNull();
    const first = ensurePipePath({ DASHLAMP_HOME: a }, 'win32');
    expect(first).toMatch(/^\\\\\.\\pipe\\dashlamp-[A-Za-z0-9._-]+-[0-9a-f]{32}$/);
    expect(ensurePipePath({ DASHLAMP_HOME: a }, 'win32')).toBe(first);
    expect(pipePath({ DASHLAMP_HOME: a }, 'win32')).toBe(first);
    expect(ensurePipePath({ DASHLAMP_HOME: b }, 'win32')).not.toBe(first);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(a, 'pipe-name.json')).mode & 0o077).toBe(0);
    // DASHLAMP_PIPE still overrides, for tests.
    expect(pipePath({ DASHLAMP_HOME: a, DASHLAMP_PIPE: 'x' }, 'win32')).toBe('x');
  });

  it.each([['not JSON', '{ nope'], ['a path', JSON.stringify({ name: '..\\..\\evil' })], ['the old fixed name', JSON.stringify({ name: 'dashlamp-sam' })]])(
    'ignores a stored name that is %s',
    (_label, content) => {
      const home = tempDir();
      fs.writeFileSync(path.join(home, 'pipe-name.json'), content);
      expect(readPipeName(home)).toBeNull();
      expect(pipePath({ DASHLAMP_HOME: home }, 'win32')).toBeNull();
    },
  );

  it('with no stored name, a command says the companion is not running', async () => {
    const o = io({ DASHLAMP_HOME: tempDir() });
    const code = await runCli(['status'], o.io);
    expect(code).toBe(1);
    expect(o.lines.join('\n')).toContain('not running');
  });
});

describe('cli: talking to the daemon', () => {
  it('says plainly when the companion is not running', async () => {
    const home = tempDir();
    const o = io({ DASHLAMP_PIPE: testPipe(home), DASHLAMP_HOME: home });
    expect(await runCli(['status'], o.io)).toBe(1);
    expect(o.lines.join('\n')).toContain('not running');
  });

  it('a phone name from the server cannot print a fake line in phones or trust', async () => {
    h = await startHarness({ trustPhone: false });
    const hh = h;
    const env = { DASHLAMP_PIPE: hh.pipe, DASHLAMP_HOME: hh.home };
    // The server renames the genuine phone so that its row seems to end, followed by a fake "trusted" row.
    const fake = `Old tablet  (${hh.phone.deviceId})\n0000-1111-2222-3333-4444  trusted     My iPhone\u202E`;
    hh.cloud.phones = [{ ...hh.phone.listing(), name: fake }];
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    let o = io(env);
    expect(await runCli(['phones'], o.io)).toBe(0);
    const rows = o.lines.filter((l) => /^[0-9a-f]{4}-/.test(l));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('NOT trusted');
    expect(o.lines.join('\n')).not.toMatch(/[\u202E]/);
    o = io(env);
    expect(await runCli(['trust', hh.phone.fingerprint], o.io)).toBe(0);
    expect(o.lines).toHaveLength(1);
    // What is kept on disk for this phone is one line too.
    const stored = JSON.parse(fs.readFileSync(path.join(hh.home, 'trusted-phones.json'), 'utf8'));
    expect(JSON.stringify(stored)).not.toContain('\\n');
  });

  it('status, away, phones, trust, sync and stop', async () => {
    h = await startHarness({ trustPhone: false });
    const env = { DASHLAMP_PIPE: h.pipe, DASHLAMP_HOME: h.home };
    let o = io(env);
    expect(await runCli(['status'], o.io)).toBe(0);
    expect(o.lines.join('\n')).toContain('Away: no');

    o = io(env);
    expect(await runCli(['trust', h.phone.fingerprint], o.io)).toBe(0);
    expect(o.lines.join('\n')).toContain('Trusted "Pixel 9"');

    o = io(env);
    expect(await runCli(['phones'], o.io)).toBe(0);
    expect(o.lines.join('\n')).toContain(`${h.phone.fingerprint}  trusted`);

    o = io(env);
    expect(await runCli(['away', 'on'], o.io)).toBe(0);
    expect(o.lines[0]).toMatch(/^Away\./);

    o = io(env);
    expect(await runCli(['sync'], o.io)).toBe(0);
    expect(o.lines[0]).toMatch(/^Synced\./);

    o = io(env);
    expect(await runCli(['status', '--json'], o.io)).toBe(0);
    expect(JSON.parse(o.lines[0]!)).toMatchObject({ ok: true, away: true, paired: true, trusted_phones: 1 });

    o = io(env);
    expect(await runCli(['trust', '0000-0000-0000-0000-0000'], o.io)).toBe(1);
    expect(o.lines.join('\n')).toContain('No phone with that fingerprint');

    o = io(env);
    expect(await runCli(['stop'], o.io)).toBe(0);
    const d = h.daemon;
    await waitFor(() => !d.running, 3000, 'the daemon to stop');
  });

  it('doctor: every check passes on a healthy setup; clock skew is caught', async () => {
    h = await startHarness();
    const settings = path.join(tempDir(), 'settings.json');
    await runCli(['install-hooks', '--settings-file', settings, '--home', h.home], io().io);
    const env = { DASHLAMP_PIPE: h.pipe, DASHLAMP_HOME: h.home };
    let o = io(env);
    o.io!.oneShot = async () => ({ outcome: 'ok', ms: 2000 });
    const code = await runCli(['doctor', '--settings-file', settings, '--hooks-file', path.join(tempDir(), 'none.json')], o.io);
    const text = o.lines.join('\n');
    expect(text).toContain(' ok   Companion running');
    expect(text).toContain(' ok   Paired with a server');
    expect(text).toContain(' ok   Server reachable');
    expect(text).toContain(' ok   Clock in step with the server');
    expect(text).toContain(' ok   Claude Code hooks installed');
    expect(text).toContain(' ok   Other tools that start Claude by themselves still finish normally');
    expect(text).toContain(' --   Antigravity hooks installed');
    expect(code).toBe(0);
    expect(text).not.toContain(h.cloud.token);

    h.cloud.serverTimeOffset = 300;
    o = io(env);
    o.io!.oneShot = async () => ({ outcome: 'hung', ms: 45_000 });
    expect(await runCli(['doctor', '--settings-file', settings, '--hooks-file', path.join(tempDir(), 'none.json')], o.io)).toBe(1);
    expect(o.lines.join('\n')).toMatch(/FAIL {2}Other tools that start Claude.*still going after 45\.0 s/);
    expect(o.lines.join('\n')).toMatch(/FAIL {2}Clock in step with the server: This PC's clock is off by -?\d+ s/);
  });
});

describe('small parts', () => {
  it('server URLs must be https, except this machine', () => {
    expect(checkServerUrl('https://dashlamp.example.com/x')).toEqual({ ok: true, url: 'https://dashlamp.example.com' });
    expect(checkServerUrl('http://localhost:3210')).toEqual({ ok: true, url: 'http://localhost:3210' });
    expect(checkServerUrl('http://127.0.0.1:3210').ok).toBe(true);
    expect(checkServerUrl('http://dashlamp.example.com').ok).toBe(false);
    expect(checkServerUrl('ftp://x').ok).toBe(false);
    expect(checkServerUrl('not a url').ok).toBe(false);
  });

  it('the polling channel backs off on failure and recovers', async () => {
    let calls = 0;
    let fail = true;
    const got: unknown[] = [];
    const ch = new PollingReplyChannel({
      intervalMs: 10,
      maxBackoffMs: 80,
      fetchOnce: async () => {
        calls++;
        if (fail) throw new Error('down');
        return { replies: ['r'], server_time: 1 };
      },
      sink: async (r) => void got.push(...r),
    });
    ch.start();
    ch.start();
    await sleep(250);
    expect(calls).toBeGreaterThan(1);
    expect(calls).toBeLessThan(12); // 10 ms polling would have made ~25 calls without backoff
    fail = false;
    await waitFor(() => got.length > 0, 2000);
    ch.stop();
    const n = calls;
    await sleep(60);
    expect(calls).toBe(n);
    expect(ch.running).toBe(false);
  });
});
