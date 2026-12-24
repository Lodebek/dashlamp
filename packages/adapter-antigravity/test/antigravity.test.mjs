import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeCompanion, runHook, tempDir as makeTempDir, testPipePath } from '../../adapter-claude-code/test/helpers.mjs';
import {
  ENTRY_NAME,
  HooksFileError,
  buildEntry,
  hooksStatus,
  installHooks,
  q,
  storedCommand,
  uninstallHooks,
  wrapperPath,
  wrapperText,
} from '../install.mjs';

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hook.mjs');
const WIN = process.platform === 'win32';

// Shape per the Antigravity hooks page (camelCase); not recorded from a live run.
const stopPayload = {
  conversationId: 'conv-1234',
  workspacePaths: ['C:\\work\\demo-project'],
  transcriptPath: 'C:\\Users\\Tester\\.gemini\\t.jsonl',
  artifactDirectoryPath: 'C:\\Users\\Tester\\.gemini\\a',
  modelName: 'gemini-3',
  lastUserInput: 'Refactor billing',
  hookEventName: 'Stop',
  cwd: 'C:\\work\\demo-project',
  rootConversationId: 'conv-1234',
  executionNum: 1,
  terminationReason: 'NO_TOOL_CALL',
  fullyIdle: true,
  continuationActive: false,
};

let companion = null;
const cleanups = [];

// Every hook run here gets a state folder of its own, never this person's real one.
let realHome;
beforeAll(() => {
  realHome = process.env.DASHLAMP_HOME;
  process.env.DASHLAMP_HOME = makeTempDir();
});
afterAll(() => {
  fs.rmSync(process.env.DASHLAMP_HOME, { recursive: true, force: true });
  if (realHome === undefined) delete process.env.DASHLAMP_HOME;
  else process.env.DASHLAMP_HOME = realHome;
});
afterEach(async () => {
  await companion?.close();
  companion = null;
  for (const f of cleanups.splice(0)) {
    try {
      f();
    } catch {
      /* a handle may linger on Windows */
    }
  }
});

/** A temp folder removed after the test. */
function tempDir() {
  const d = makeTempDir();
  cleanups.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

/** A folder holding a copy of the hook script, as the installed program has it (<state folder>/app/hooks). */
function hookFolder(name = 'hooks') {
  const dir = path.join(tempDir(), name);
  fs.mkdirSync(dir, { recursive: true });
  const hook = path.join(dir, 'antigravity.mjs');
  fs.copyFileSync(HOOK, hook);
  return hook;
}

describe('antigravity hook.mjs', () => {
  it('finds the companion through the random pipe name stored in the state folder', async () => {
    const home = tempDir();
    const name = `dashlamp-test-${randomBytes(16).toString('hex')}`;
    fs.writeFileSync(path.join(home, 'pipe-name.json'), JSON.stringify({ name }));
    const pipe = WIN ? `\\\\.\\pipe\\${name}` : path.join(home, 'companion.sock');
    companion = await fakeCompanion(pipe, () => ({ t: 'result', action: 'continue', text: 'go on' }));
    const r = await runHook(HOOK, ['Stop'], stopPayload, { DASHLAMP_PIPE: '', DASHLAMP_HOME: home });
    expect(JSON.parse(r.stdout)).toMatchObject({ decision: 'continue' });
  });

  it.runIf(WIN)('with no stored pipe name it exits 0 at once', async () => {
    const r = await runHook(HOOK, ['Stop'], stopPayload, { DASHLAMP_PIPE: '', DASHLAMP_HOME: tempDir() });
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(r.ms).toBeLessThan(500);
  });

  it('continue prints {"decision":"continue","reason":...}', async () => {
    const pipe = testPipePath();
    companion = await fakeCompanion(pipe, () => ({ t: 'result', action: 'continue', text: 'Reply from Pixel: go on.' }));
    const r = await runHook(HOOK, ['Stop'], stopPayload, { DASHLAMP_PIPE: pipe });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(JSON.stringify({ decision: 'continue', reason: 'Reply from Pixel: go on.' }));
    expect(companion.requests[0]).toMatchObject({ t: 'hook', adapter: 'antigravity', event: 'Stop', mode: 'block' });
    expect(companion.requests[0].payload).toEqual(stopPayload);
  });

  it('pass prints nothing', async () => {
    const pipe = testPipePath();
    companion = await fakeCompanion(pipe, () => ({ t: 'result', action: 'pass' }));
    const r = await runHook(HOOK, ['Stop'], stopPayload, { DASHLAMP_PIPE: pipe });
    expect(r).toMatchObject({ code: 0, stdout: '' });
  });

  it('SessionStart registers and prints nothing, even if the companion offers context', async () => {
    const pipe = testPipePath();
    companion = await fakeCompanion(pipe, () => ({ t: 'result', action: 'context', text: 'x' }));
    const r = await runHook(HOOK, ['SessionStart'], { ...stopPayload, hookEventName: 'SessionStart' }, { DASHLAMP_PIPE: pipe });
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(companion.requests[0].event).toBe('SessionStart');
  });

  it('fails open fast when the companion is not running', async () => {
    const r = await runHook(HOOK, ['Stop'], stopPayload, { DASHLAMP_PIPE: testPipePath() });
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(r.ms).toBeLessThan(500);
  });

  it('ignores answers that do not fit (permission on a Stop)', async () => {
    const pipe = testPipePath();
    companion = await fakeCompanion(pipe, () => ({ t: 'result', action: 'permission', behavior: 'allow' }));
    const r = await runHook(HOOK, ['Stop'], stopPayload, { DASHLAMP_PIPE: pipe });
    expect(r).toMatchObject({ code: 0, stdout: '' });
  });
});

describe('the command cmd.exe is given (pure rules)', () => {
  it('a wrapper path cmd.exe reads plainly is stored bare; one with a space in one pair of quotes', () => {
    expect(storedCommand('C:\\Users\\Sam\\.dashlamp\\app\\hooks\\dashlamp-antigravity-stop-0a1b2c3d.cmd')).toBe(
      'C:\\Users\\Sam\\.dashlamp\\app\\hooks\\dashlamp-antigravity-stop-0a1b2c3d.cmd',
    );
    expect(storedCommand('C:\\Users\\José\\x.cmd')).toBe('C:\\Users\\José\\x.cmd');
    expect(storedCommand('C:\\Users\\Sam Smith\\x.cmd')).toBe('"C:\\Users\\Sam Smith\\x.cmd"');
    expect(storedCommand('C:\\Users\\a,b;c=d\\x.cmd')).toBe('"C:\\Users\\a,b;c=d\\x.cmd"');
  });

  it('refuses a wrapper path no single form keeps safe in every way cmd.exe may be called', () => {
    for (const bad of ['C:\\a&b\\x.cmd', 'C:\\a (b)\\x.cmd', 'C:\\100%\\x.cmd', 'C:\\a!b\\x.cmd', 'C:\\a^b\\x.cmd', 'C:\\a|b\\x.cmd', 'C:\\a<b\\x.cmd', 'C:\\a@b\\x.cmd', 'C:\\a"b\\x.cmd', 'C:\\a\nb\\x.cmd']) {
      expect(() => storedCommand(bad), bad).toThrow(HooksFileError);
    }
  });

  it('the wrapper holds the whole node command, names the hook by its own folder, and doubles %', () => {
    const t = wrapperText({ node: 'C:/Tools/100%/node.exe', hookName: 'antigravity.mjs', event: 'Stop' });
    const lines = t.split('\r\n');
    expect(lines[0]).toBe('@echo off');
    expect(lines[1]).toMatch(/^rem DashLamp hook wrapper for Google Antigravity\./);
    expect(lines[2]).toBe('setlocal DisableDelayedExpansion');
    expect(lines[3]).toBe('"C:\\Tools\\100%%\\node.exe" "%~dp0antigravity.mjs" Stop --max-wait 3580 --dashlamp-hook');
    expect(lines[4]).toBe('exit /b %ERRORLEVEL%');
    expect(t.endsWith('\r\n')).toBe(true);
    expect(wrapperText({ node: 'C:\\Program Files\\nodejs\\node.exe', hookName: 'hook.mjs', event: 'SessionStart' }).split('\r\n')[3]).toBe(
      '"C:\\Program Files\\nodejs\\node.exe" "%~dp0hook.mjs" SessionStart --dashlamp-hook',
    );
  });

  it('refuses a Node path a .cmd file cannot name reliably, and odd hook names', () => {
    expect(() => wrapperText({ node: 'C:\\Users\\José\\node.exe', hookName: 'hook.mjs', event: 'Stop' })).toThrow(/plain ASCII/);
    expect(() => wrapperText({ node: 'C:\\a"b\\node.exe', hookName: 'hook.mjs', event: 'Stop' })).toThrow(HooksFileError);
    expect(() => wrapperText({ node: 'node', hookName: 'hook.mjs', event: 'Stop' })).toThrow(HooksFileError);
    expect(() => wrapperText({ node: 'C:\\n\\node.exe', hookName: 'a&b.mjs', event: 'Stop' })).toThrow(HooksFileError);
  });

  it('macOS and Linux: one command line, absolute Node path, every part single-quoted', () => {
    expect(q("/home/o'brien/hook.mjs")).toBe("'/home/o'\\''brien/hook.mjs'");
    expect(q('/opt/$HOME/`id`')).toBe("'/opt/$HOME/`id`'");
    const e = buildEntry({ platform: 'linux', node: '/usr/local/bin/node', hookPath: "/home/o'brien/hook.mjs" });
    expect(e.Stop[0].command).toBe(["/usr/local/bin/node", "/home/o'brien/hook.mjs", 'Stop', '--max-wait', '3580', '--dashlamp-hook'].map(q).join(' '));
    expect(e.SessionStart[0]).toMatchObject({ type: 'command', timeout: 10 });
    expect(e.Stop[0].timeout).toBe(3600);
  });

  it('two hooks files beside the same hook get different wrapper names', () => {
    const a = wrapperPath('C:/x/hooks/antigravity.mjs', 'C:/one/hooks.json', 'Stop');
    const b = wrapperPath('C:/x/hooks/antigravity.mjs', 'C:/two/hooks.json', 'Stop');
    expect(a).toMatch(/^C:\\x\\hooks\\dashlamp-antigravity-stop-[0-9a-f]{8}\.cmd$/);
    expect(a).not.toBe(b);
    expect(wrapperPath('C:/x/hooks/antigravity.mjs', 'c:\\ONE\\hooks.json', 'Stop')).toBe(a);
  });
});

describe('antigravity installer', () => {
  const other = { 'lint-on-save': { enabled: true, PostToolUse: [{ matcher: 'write_file', hooks: [{ type: 'command', command: 'npm run lint' }] }] } };

  it('adds one named entry, keeps others, backs up, is idempotent, uninstalls cleanly', () => {
    const hook = hookFolder();
    const dir = tempDir();
    const f = path.join(dir, 'hooks.json');
    fs.writeFileSync(f, JSON.stringify(other));
    const r1 = installHooks({ hooksFile: f, hookPath: hook });
    expect(r1.changed).toBe(true);
    expect(fs.readFileSync(r1.backupPath, 'utf8')).toBe(JSON.stringify(other));
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    expect(data['lint-on-save']).toEqual(other['lint-on-save']);
    expect(data[ENTRY_NAME].Stop[0]).toMatchObject({ type: 'command', timeout: 3600 });
    expect(data[ENTRY_NAME].SessionStart[0]).toMatchObject({ type: 'command', timeout: 10 });
    if (WIN) {
      expect(r1.wrappers).toHaveLength(2);
      const stopWrapper = r1.wrappers.find((w) => /-stop-/.test(w));
      expect(data[ENTRY_NAME].Stop[0].command).toBe(storedCommand(stopWrapper));
      expect(path.dirname(stopWrapper)).toBe(path.dirname(hook));
      expect(fs.readFileSync(stopWrapper, 'utf8')).toContain(`"%~dp0antigravity.mjs" Stop --max-wait 3580 --dashlamp-hook`);
      expect(fs.readFileSync(stopWrapper, 'utf8')).toContain(`"${process.execPath.replace(/%/g, '%%')}"`);
    } else {
      expect(data[ENTRY_NAME].Stop[0].command.startsWith(q(process.execPath) + ' ')).toBe(true);
    }
    expect(hooksStatus({ hooksFile: f }).installed).toBe(true);
    const again = installHooks({ hooksFile: f, hookPath: hook });
    expect(again).toMatchObject({ changed: false, backupPath: null });
    const u = uninstallHooks({ hooksFile: f });
    expect(u.changed).toBe(true);
    expect(JSON.parse(fs.readFileSync(f, 'utf8'))).toEqual(other);
    for (const w of r1.wrappers) expect(fs.existsSync(w), w).toBe(false);
    expect(u.removedWrappers.sort()).toEqual([...r1.wrappers].sort());
    expect(hooksStatus({ hooksFile: f }).installed).toBe(false);
  });

  it.runIf(WIN)('two hooks files share a hook folder: uninstalling one leaves the other working', () => {
    const hook = hookFolder();
    const a = path.join(tempDir(), 'hooks.json');
    const b = path.join(tempDir(), 'hooks.json');
    const ra = installHooks({ hooksFile: a, hookPath: hook });
    const rb = installHooks({ hooksFile: b, hookPath: hook });
    uninstallHooks({ hooksFile: a });
    for (const w of ra.wrappers) expect(fs.existsSync(w)).toBe(false);
    for (const w of rb.wrappers) expect(fs.existsSync(w)).toBe(true);
    expect(hooksStatus({ hooksFile: b }).installed).toBe(true);
  });

  it.runIf(WIN)('installing again after the hook moved removes the wrappers the old entry used', () => {
    const f = path.join(tempDir(), 'hooks.json');
    const first = installHooks({ hooksFile: f, hookPath: hookFolder('old') });
    const second = installHooks({ hooksFile: f, hookPath: hookFolder('new') });
    expect(second.changed).toBe(true);
    for (const w of first.wrappers) expect(fs.existsSync(w)).toBe(false);
    for (const w of second.wrappers) expect(fs.existsSync(w)).toBe(true);
  });

  it.runIf(WIN)('an entry written before wrappers (several quoted parts) counts as not installed, and a re-install fixes it', () => {
    const hook = hookFolder();
    const f = path.join(tempDir(), 'hooks.json');
    const old = `"C:/Program Files/nodejs/node.exe" "${hook.replace(/\\/g, '/')}" "Stop" "--max-wait" "3580" "--dashlamp-hook"`;
    fs.writeFileSync(f, JSON.stringify({ [ENTRY_NAME]: { enabled: true, Stop: [{ type: 'command', command: old, timeout: 3600 }] } }));
    expect(hooksStatus({ hooksFile: f }).installed).toBe(false);
    expect(installHooks({ hooksFile: f, hookPath: hook }).changed).toBe(true);
    expect(hooksStatus({ hooksFile: f }).installed).toBe(true);
  });

  it.runIf(WIN)('a deleted wrapper counts as not installed', () => {
    const f = path.join(tempDir(), 'hooks.json');
    const r = installHooks({ hooksFile: f, hookPath: hookFolder() });
    fs.unlinkSync(r.wrappers.find((w) => /-stop-/.test(w)));
    expect(hooksStatus({ hooksFile: f }).installed).toBe(false);
  });

  it.runIf(WIN)('refuses, writing nothing: a missing hook script, a file in the way that is not ours, an unsafe folder', () => {
    const f = path.join(tempDir(), 'hooks.json');
    expect(() => installHooks({ hooksFile: f, hookPath: path.join(tempDir(), 'nothing-here.mjs') })).toThrow(/not there/);
    expect(fs.existsSync(f)).toBe(false);

    const hook = hookFolder();
    const inTheWay = wrapperPath(hook, f, 'Stop');
    fs.writeFileSync(inTheWay, '@echo off\r\necho someone else\r\n');
    expect(() => installHooks({ hooksFile: f, hookPath: hook })).toThrow(/not written by DashLamp/);
    expect(fs.existsSync(f)).toBe(false);
    expect(fs.readFileSync(inTheWay, 'utf8')).toBe('@echo off\r\necho someone else\r\n');
    expect(fs.existsSync(wrapperPath(hook, f, 'SessionStart'))).toBe(false);

    const odd = hookFolder('a&b (c)');
    expect(() => installHooks({ hooksFile: f, hookPath: odd })).toThrow(HooksFileError);
    expect(fs.existsSync(f)).toBe(false);
    expect(fs.readdirSync(path.dirname(odd))).toEqual(['antigravity.mjs']);
  });

  it('creates a missing file and folder', () => {
    const dir = tempDir();
    const f = path.join(dir, 'config', 'hooks.json');
    expect(installHooks({ hooksFile: f, hookPath: hookFolder() }).changed).toBe(true);
    expect(hooksStatus({ hooksFile: f }).installed).toBe(true);
  });

  it('refuses malformed JSON without writing', () => {
    const dir = tempDir();
    const f = path.join(dir, 'hooks.json');
    fs.writeFileSync(f, '{ nope');
    const hook = hookFolder();
    expect(() => installHooks({ hooksFile: f, hookPath: hook })).toThrow(HooksFileError);
    expect(fs.readFileSync(f, 'utf8')).toBe('{ nope');
    expect(fs.readdirSync(dir)).toEqual(['hooks.json']);
    expect(fs.readdirSync(path.dirname(hook))).toEqual(['antigravity.mjs']);
  });
});

/**
 * Runs a stored command through the real cmd.exe, with the payload on stdin.
 * 'node-shell' is what Node's spawn(command, {shell: true}) runs: cmd.exe /d /s /c "<command>".
 * 'plain' is cmd.exe /c <command>, the string passed as it is (a launcher that adds no quoting).
 * (Go's exec.Command("cmd.exe", "/c", command) passes a command with no quote and no space
 * unchanged, so for a bare command it is the 'plain' case; a quoted one it breaks.)
 * 'delayed' is 'plain' with delayed expansion forced on (cmd.exe /v:on /c <command>).
 */
function runThroughCmd(shape, command, payload, env) {
  const line = shape === 'node-shell' ? `/d /s /c "${command}"` : shape === 'delayed' ? `/v:on /c ${command}` : `/c ${command}`;
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.env.ComSpec || 'cmd.exe', [line], { windowsVerbatimArguments: true, windowsHide: true, env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    child.stdin.end(JSON.stringify(payload));
  });
}

describe.runIf(WIN)('the installed command, run by the real cmd.exe', () => {
  const answer = { t: 'result', action: 'continue', text: 'Reply from Pixel 9: ship it & say "done" 100%' };
  const want = JSON.stringify({ decision: 'continue', reason: answer.text });

  for (const [label, folder, form] of [
    ['a folder without spaces (stored bare)', 'hooks', 'bare'],
    ['a folder with a space (stored in quotes)', 'my hooks', 'quoted'],
    ['a folder with a space and non-ASCII letters (stored in quotes)', 'José Жора hooks', 'quoted'],
  ]) {
    it(`${label}: the reply comes back exactly, with cmd /d /s /c "..." and with a plain cmd /c`, async () => {
      const hook = hookFolder(folder);
      const f = path.join(tempDir(), 'hooks.json');
      installHooks({ hooksFile: f, hookPath: hook });
      const command = JSON.parse(fs.readFileSync(f, 'utf8'))[ENTRY_NAME].Stop[0].command;
      expect(command.startsWith('"')).toBe(form === 'quoted');
      const pipe = testPipePath();
      companion = await fakeCompanion(pipe, () => answer);
      const shapes = ['node-shell', 'plain'];
      for (const shape of shapes) {
        const r = await runThroughCmd(shape, command, stopPayload, { DASHLAMP_PIPE: pipe });
        expect(r, shape).toMatchObject({ code: 0, stdout: want, stderr: '' });
      }
      expect(companion.requests).toHaveLength(shapes.length);
      for (const req of companion.requests) {
        expect(req).toMatchObject({ t: 'hook', adapter: 'antigravity', event: 'Stop', mode: 'block' });
        expect(req.payload).toEqual(stopPayload);
      }
    });
  }

  it('the old form (every part quoted) breaks under a plain cmd /c: the reason for the wrappers', async () => {
    const hook = hookFolder();
    const old = [process.execPath.replace(/\\/g, '/'), hook.replace(/\\/g, '/'), 'Stop', '--dashlamp-hook'].map((p) => `"${p}"`).join(' ');
    const pipe = testPipePath();
    companion = await fakeCompanion(pipe, () => answer);
    expect(await runThroughCmd('node-shell', old, stopPayload, { DASHLAMP_PIPE: pipe })).toMatchObject({ code: 0, stdout: want });
    const plain = await runThroughCmd('plain', old, stopPayload, { DASHLAMP_PIPE: pipe });
    expect(plain.code).not.toBe(0);
    expect(plain.stdout).toBe('');
    expect(plain.stderr).toMatch(/is not recognized|syntax is incorrect/);
  });

  it('a Node path holding % & ! ^ ( ) and spaces still runs, even with delayed expansion on', async () => {
    const dir = path.join(tempDir(), 'n 100%PATH% & !x! ^y (z)');
    fs.mkdirSync(dir, { recursive: true });
    const node = path.join(dir, 'node.exe');
    try {
      fs.linkSync(process.execPath, node);
    } catch {
      fs.copyFileSync(process.execPath, node);
    }
    const hook = hookFolder();
    const f = path.join(tempDir(), 'hooks.json');
    installHooks({ hooksFile: f, hookPath: hook, node });
    const command = JSON.parse(fs.readFileSync(f, 'utf8'))[ENTRY_NAME].Stop[0].command;
    const pipe = testPipePath();
    companion = await fakeCompanion(pipe, () => answer);
    expect(fs.readFileSync(wrapperPath(hook, f, 'Stop'), 'utf8')).toContain('100%%PATH%%');
    for (const shape of ['node-shell', 'plain', 'delayed']) {
      expect(await runThroughCmd(shape, command, stopPayload, { DASHLAMP_PIPE: pipe }), shape).toMatchObject({ code: 0, stdout: want, stderr: '' });
    }
  });

  it('companion not running: through cmd.exe the hook still ends at once with no output (fail open)', async () => {
    const hook = hookFolder();
    const f = path.join(tempDir(), 'hooks.json');
    installHooks({ hooksFile: f, hookPath: hook });
    const command = JSON.parse(fs.readFileSync(f, 'utf8'))[ENTRY_NAME].Stop[0].command;
    for (const shape of ['node-shell', 'plain']) {
      const r = await runThroughCmd(shape, command, stopPayload, { DASHLAMP_PIPE: testPipePath() });
      expect(r, shape).toMatchObject({ code: 0, stdout: '', stderr: '' });
      expect(r.ms, shape).toBeLessThan(3000);
    }
  });
});

describe('antigravity hook.mjs: payload shape capture', () => {
  const shapes = (home) => path.join(home, 'debug', 'antigravity-payload-shapes.jsonl');

  it('records key names, types and lengths, never a value, even with no companion running', async () => {
    const home = tempDir();
    const r = await runHook(HOOK, ['Stop'], { ...stopPayload, 'C:\\secret\\path': 'x' }, { DASHLAMP_PIPE: testPipePath(), DASHLAMP_HOME: home });
    expect(r).toMatchObject({ code: 0, stdout: '' });
    const text = fs.readFileSync(shapes(home), 'utf8');
    const row = JSON.parse(text.trim());
    expect(row.event).toBe('Stop');
    expect(row.keys.lastUserInput).toEqual({ type: 'string', length: stopPayload.lastUserInput.length });
    expect(row.keys.workspacePaths).toEqual({ type: 'array', length: 1 });
    expect(row.keys.fullyIdle).toEqual({ type: 'boolean' });
    for (const secret of ['Refactor', 'billing', 'demo-project', 'conv-1234', 'gemini', 'secret']) expect(text).not.toContain(secret);
  });

  it('keeps at most 200 lines and 64 KB', async () => {
    const home = tempDir();
    fs.mkdirSync(path.join(home, 'debug'));
    fs.writeFileSync(shapes(home), '{"old":1}\n'.repeat(500));
    await runHook(HOOK, ['SessionStart'], stopPayload, { DASHLAMP_PIPE: testPipePath(), DASHLAMP_HOME: home });
    const lines = fs.readFileSync(shapes(home), 'utf8').trim().split('\n');
    expect(lines.length).toBeLessThanOrEqual(200);
    expect(JSON.parse(lines.at(-1)).event).toBe('SessionStart');
    expect(fs.statSync(shapes(home)).size).toBeLessThanOrEqual(64 * 1024);
  });

  it('a capture that cannot be written changes nothing, and no state folder is created', async () => {
    const home = tempDir();
    fs.writeFileSync(path.join(home, 'debug'), 'not a folder');
    const r = await runHook(HOOK, ['Stop'], stopPayload, { DASHLAMP_PIPE: testPipePath(), DASHLAMP_HOME: home });
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    const missing = path.join(tempDir(), 'none');
    await runHook(HOOK, ['Stop'], stopPayload, { DASHLAMP_PIPE: testPipePath(), DASHLAMP_HOME: missing });
    expect(fs.existsSync(missing)).toBe(false);
  });
});
