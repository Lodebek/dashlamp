/**
 * doctor's self-test: Claude Code run once by itself, the way another tool would run it, with the
 * hooks of the given settings file. A hook that holds such a run hangs every tool that starts Claude.
 * One small model call. Never shows a window.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface OneShotResult {
  outcome: 'ok' | 'hung' | 'failed';
  ms: number;
  why?: string;
}

export type OneShot = (settingsFile: string) => Promise<OneShotResult>;

const LIMIT_MS = 45_000;

export const runOneShot: OneShot = (settingsFile) =>
  new Promise((resolve) => {
    const started = Date.now();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-doctor-'));
    // An outside tool has not opted in, and Claude Code sets its own variables for what it starts.
    const env = { ...process.env };
    delete env.DASHLAMP_CONNECT;
    delete env.CLAUDE_CODE_SESSION_ATTENDED;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const win = process.platform === 'win32';
    const args = ['-p', 'OK?', '--model', 'haiku', '--setting-sources', 'project', '--settings', path.resolve(settingsFile)];
    // Windows: claude may be a .cmd file, which needs the shell; every part is quoted for it.
    const child = win
      ? spawn(['claude', ...args.map((a) => `"${a}"`)].join(' '), { cwd, env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      : spawn('claude', args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    let done = false;
    child.stdout?.on('data', (d) => (out += String(d)));
    const finish = (r: Omit<OneShotResult, 'ms'>): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        fs.rmSync(cwd, { recursive: true, force: true });
      } catch {
        /* the temp cleaner gets it */
      }
      resolve({ ...r, ms: Date.now() - started });
    };
    const timer = setTimeout(() => {
      // Only the tree this test started.
      try {
        if (child.pid && win) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        else if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
      finish({ outcome: 'hung' });
    }, LIMIT_MS);
    child.on('error', (e) => finish({ outcome: 'failed', why: e.message }));
    child.on('close', (code) =>
      finish(code === 0 && out.trim() !== '' ? { outcome: 'ok' } : { outcome: 'failed', why: `exit code ${code}` }),
    );
  });
