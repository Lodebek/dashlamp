// Chooses and prepares the standing listener for this machine (listener/PROTOCOL.md).
//
//   Windows        a C# program compiled here, now, by the .NET Framework compiler that ships with
//                  Windows (csc.exe). Nothing is downloaded and no binary is shipped.
//   macOS, Linux   the POSIX sh script.
//   anywhere else, or when the above is unavailable or fails: the Node script (about 44 MB while idle).
//
// Never throws for "cannot use that one": it falls back and says why in `reason`.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LISTENER_TIMEOUT_SECONDS = 604800;

/** The listener sources in the repository layout. */
export function listenerSourceDir() {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'listener');
}

function sha(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
}

function copyIfChanged(from, to, mode) {
  const want = fs.readFileSync(from);
  let have = null;
  try {
    have = fs.readFileSync(to);
  } catch {
    /* not there yet */
  }
  if (have === null || !have.equals(want)) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const tmp = `${to}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, want, { mode });
    fs.renameSync(tmp, to);
  }
  return to;
}

function compileWindows(src, dir, env) {
  const csc = path.join(env.WINDIR ?? env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!fs.existsSync(csc)) return { ok: false, reason: `The .NET Framework compiler was not found at ${csc}.` };
  // Named by what it was built from: a program that is running cannot be replaced, and a new
  // source then simply gets a new name.
  const exe = path.join(dir, `dashlamp-listener-${sha(src)}.exe`);
  if (fs.existsSync(exe)) return { ok: true, exe };
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `build-${process.pid}.exe`);
  const r = spawnSync(csc, ['/nologo', '/optimize+', '/target:winexe', `/out:${tmp}`, src], { encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  if (r.status !== 0 || !fs.existsSync(tmp)) {
    fs.rmSync(tmp, { force: true });
    return { ok: false, reason: `The compiler failed (${(r.stdout || r.stderr || String(r.error ?? '')).split(/\r?\n/).find((l) => /error/i.test(l)) ?? 'no message'}).` };
  }
  fs.renameSync(tmp, exe);
  // Older builds that no session is using any more.
  for (const f of fs.readdirSync(dir)) {
    if (/^dashlamp-listener-[0-9a-f]{12}\.exe$/.test(f) && path.join(dir, f) !== exe) {
      try {
        fs.rmSync(path.join(dir, f), { force: true });
      } catch {
        /* a session is still running it (Windows refuses); it goes on a later install */
      }
    }
  }
  return { ok: true, exe };
}

/**
 * @param {{home: string, sourceDir?: string, platform?: string, node?: string, env?: Record<string,string|undefined>, prefer?: 'exe'|'sh'|'node'}} opts
 * @returns {{kind: 'exe'|'sh'|'node', command: string, args: string[], reason: string|null}} args end with the home folder
 */
export function prepareListener(opts) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = path.resolve(opts.home);
  const sourceDir = opts.sourceDir ?? listenerSourceDir();
  const dir = path.join(home, 'listener');
  const node = (opts.node ?? process.execPath).replace(/\\/g, '/');
  let reason = null;

  if (platform === 'win32' && opts.prefer !== 'node') {
    const c = compileWindows(path.join(sourceDir, 'Listener.cs'), dir, env);
    if (c.ok) return { kind: 'exe', command: c.exe.replace(/\\/g, '/'), args: [home.replace(/\\/g, '/')], reason: null };
    reason = c.reason;
  } else if ((platform === 'linux' || platform === 'darwin') && opts.prefer !== 'node') {
    const sh = copyIfChanged(path.join(sourceDir, 'listener.sh'), path.join(dir, 'listener.sh'), 0o755);
    return { kind: 'sh', command: '/bin/sh', args: [sh, home], reason: null };
  } else if (opts.prefer !== 'node') {
    reason = `No native listener for ${platform}.`;
  }
  const js = copyIfChanged(path.join(sourceDir, 'listener.mjs'), path.join(dir, 'listener.mjs'), 0o644);
  return { kind: 'node', command: node, args: [js.replace(/\\/g, '/'), home.replace(/\\/g, '/')], reason: reason ?? 'The Node listener was asked for.' };
}

/** Remembered for `doctor`: which listener is in use and why. */
export function writeListenerInfo(home, info) {
  const file = path.join(home, 'listener', 'info.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ kind: info.kind, reason: info.reason, command: info.command, at: Math.floor(Date.now() / 1000) }) + '\n');
}

export function readListenerInfo(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, 'listener', 'info.json'), 'utf8'));
    return j && typeof j.kind === 'string' ? j : null;
  } catch {
    return null;
  }
}
