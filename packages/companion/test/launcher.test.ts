/**
 * The launcher's arguments and the helper's build. The helper is never asked to start anything here:
 * that opens a window. Its ending of a process is run, against a hidden program this test starts.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  childEnv,
  claudeArgs,
  compileHelper,
  endPosixTree,
  windowsEnd,
  type PosixProcesses,
  defaultLauncher,
  defaultNotifier,
  findClaude,
  helperInput,
  helperSource,
  quoteWindowsArg,
  tmuxArgs,
  windowsCommandLine,
  windowsStartFields,
} from '../src/launcher.js';
import { cleanupTemps, tempDir } from './helpers/harness.js';

afterAll(cleanupTemps);

const HARD = ['plain', '', 'two words', 'say "hi"', 'trailing\\', 'a\\\\"b', '--dangerously-skip-permissions', '& del *.* | echo %PATH% ^ > x', 'line one\nline two', 'ünïcode — 雨', "it's"];
const request = { sessionId: '11111111-1111-4111-8111-111111111111', folder: '/p', text: 'Message from A:\nhello', title: 'DashLamp: started from A' };

describe('what claude is given', () => {
  it('is the session id and the text, and no other flag', () => {
    expect(claudeArgs(request)).toEqual(['--session-id', request.sessionId, request.text]);
  });

  it('does not inherit what marks a session inside Claude Code', () => {
    const env = childEnv({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'x', CLAUDE_AGENT_SDK_VERSION: '1', CLAUDE_CONFIG_DIR: '/c', DASHLAMP_HOME: '/h' });
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CONFIG_DIR: '/c', DASHLAMP_HOME: '/h', CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1' });
  });
});

describe('the Windows command line', () => {
  it('quotes by the C runtime rules', () => {
    expect(quoteWindowsArg('plain')).toBe('plain');
    expect(quoteWindowsArg('')).toBe('""');
    expect(quoteWindowsArg('a b\\')).toBe('"a b\\\\"');
    expect(quoteWindowsArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(windowsCommandLine('C:\\Program Files\\c.exe', ['x y'])).toBe('"C:\\Program Files\\c.exe" "x y"');
  });

  it.runIf(process.platform === 'win32')('a real program reads back exactly the arguments given', () => {
    const script = path.join(tempDir(), 'echo.js');
    fs.writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    const r = spawnSync(process.execPath, [script, ...HARD].map(quoteWindowsArg), { argv0: `"${process.execPath}"`, windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf8' });
    expect(JSON.parse(r.stdout)).toEqual(HARD);
  });

  it('is handed to the helper as fields, with the folder and title', () => {
    const fields = windowsStartFields({ command: 'C:\\c\\claude.exe', prefix: [] }, request);
    expect(fields).toEqual(['start', 'C:\\c\\claude.exe', `"C:\\c\\claude.exe" --session-id ${request.sessionId} "Message from A:\nhello"`, '/p', request.title]);
    expect(helperInput(fields).toString('utf8').split('\0')).toEqual(fields);
    expect(() => helperInput(['a\0b'])).toThrow();
  });
});

describe('tmux', () => {
  it('passes each argument as its own word and guards a trailing semicolon', () => {
    const args = tmuxArgs({ command: '/usr/bin/claude', prefix: [] }, { ...request, text: 'x\nrm -rf /;', title: 't;' }, ['CLAUDECODE'], 'dashlamp-1');
    expect(args.slice(0, args.indexOf('--'))).toEqual(['new-session', '-d', '-s', 'dashlamp-1', '-c', '/p', '-n', 't', '-P', '-F', '#{pane_pid}']);
    expect(args.slice(args.indexOf('--') + 1)).toEqual(['env', '-u', 'CLAUDECODE', 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1', '/usr/bin/claude', '--session-id', request.sessionId, 'x\nrm -rf /\\;']);
  });
});

describe('finding claude', () => {
  it('takes the program, never the .cmd file', () => {
    const d = tempDir();
    expect(findClaude({ PATH: d }, 'win32', d)).toBeNull();
    fs.writeFileSync(path.join(d, 'claude.cmd'), '');
    expect(findClaude({ PATH: d }, 'win32', d)).toBeNull();
    const js = path.join(d, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    fs.mkdirSync(path.dirname(js), { recursive: true });
    fs.writeFileSync(js, '');
    expect(findClaude({ PATH: d }, 'win32', d)).toEqual({ command: process.execPath, prefix: [js] });
    fs.writeFileSync(path.join(d, 'claude.exe'), '');
    expect(findClaude({ PATH: d }, 'win32', d)).toEqual({ command: path.join(d, 'claude.exe'), prefix: [] });
  });
});

describe('turned off', () => {
  it('there is no launcher and no notification', () => {
    const env = { DASHLAMP_SESSION_WINDOW: 'off' };
    expect(defaultLauncher({ home: tempDir(), env })).toBeNull();
    expect(defaultNotifier({ home: tempDir(), env })).toBeNull();
  });
});

describe.runIf(process.platform === 'win32')('the helper', () => {
  it('compiles with the compiler that ships with Windows', () => {
    const r = compileHelper(tempDir(), helperSource());
    expect(r).toMatchObject({ ok: true });
  }, 120_000);
});

describe.runIf(process.platform === 'win32')('ending a process with the helper', () => {
  /** A hidden program with a hidden child of its own; prints the child's pid. */
  const PARENT = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { windowsHide: true, stdio: 'ignore' }); console.log(c.pid); setTimeout(()=>{}, 60000);`;
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  /** When a process started, in the units the helper uses. */
  const startedAt = (pid: number): string =>
    String(spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).StartTime.ToFileTimeUtc()`], { windowsHide: true, encoding: 'utf8' }).stdout).trim();

  it('ends nothing for another start time, and that process and its child for the right one', { timeout: 120_000 }, async () => {
    const built = compileHelper(tempDir(), helperSource());
    if (!built.ok) throw new Error(built.reason);
    const parent = spawn(process.execPath, ['-e', PARENT], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let child = 0;
    try {
      child = await new Promise<number>((resolve) => parent.stdout.once('data', (d) => resolve(Number(String(d).trim()))));
      const at = startedAt(parent.pid!);
      expect(await windowsEnd(built.exe, parent.pid!, String(BigInt(at) + 1n))).toBe('not_ours');
      expect(alive(parent.pid!) && alive(child)).toBe(true);
      expect(await windowsEnd(built.exe, parent.pid!, at)).toBe('ended');
      expect(alive(child)).toBe(false);
      expect(await windowsEnd(built.exe, parent.pid!, at)).toBe('not_ours');
    } finally {
      parent.kill();
      if (child && alive(child)) process.kill(child);
    }
  });
});

describe('ending a process on macOS and Linux', () => {
  function fake(stubborn: number[] = []) {
    const running = new Map<number, { ppid: number; at: string }>([
      [100, { ppid: 1, at: 'a' }],
      [101, { ppid: 100, at: 'b' }],
      [200, { ppid: 1, at: 'c' }],
    ]);
    const signals: [number, string][] = [];
    const p: PosixProcesses = {
      startedAt: (pid) => running.get(pid)?.at ?? null,
      list: () => [...running].map(([pid, v]) => ({ pid, ppid: v.ppid })),
      signal: (pid, s) => {
        signals.push([pid, s]);
        if (s === 'SIGKILL' || !stubborn.includes(pid)) running.delete(pid);
      },
      sleep: async () => undefined,
    };
    return { p, signals, running };
  }

  it('asks first, forces what stays, and touches only that process and its children', async () => {
    const f = fake([101]);
    expect(await endPosixTree(100, 'a', f.p)).toBe('ended');
    expect(f.signals.map(([pid]) => pid)).not.toContain(200);
    expect(f.signals).toContainEqual([101, 'SIGKILL']);
    expect([...f.running.keys()]).toEqual([200]);
  });

  it('does nothing when the start time is not the recorded one', async () => {
    const f = fake();
    expect(await endPosixTree(100, 'earlier', f.p)).toBe('not_ours');
    expect(f.signals).toEqual([]);
  });
});
