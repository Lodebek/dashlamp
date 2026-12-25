#!/usr/bin/env node
// DashLamp sidecar for the Google Antigravity app (antigravity.google/docs/sidecars).
//
// Antigravity starts it and keeps it running. It does one thing: when the PC program writes a
// message file for a conversation, it runs `agentapi send-message <conversation> <text>`.
// Node built-ins only. It talks to nothing but the file system and agentapi, and Antigravity never
// waits for it.
//
// Hand-off, all under <state folder>/antigravity-sidecar/:
//   alive.json                     written here: { pid, at, ready, failing }
//   inbox/<conversation>/<id>.txt  written by the PC program only
//   inbox/<conversation>/<id>.sending  the file while agentapi runs
//   inbox/<conversation>/<id>.failed   not delivered, or not known to be; never sent again
// The file is gone once agentapi accepted the message.
//
// A message goes at most once: a send whose outcome is unknown (this process died, or agentapi
// hung) is marked failed, not repeated. A send that certainly failed is retried, slower each time.
//
// agentapi is never run through a shell, so no part of a message is ever read as a command. On
// Windows it is a .bat that names the real program; that program is run directly.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MARKER = '--dashlamp-sidecar';
export const BEAT_MS = 5000;
export const TICK_MS = 500;
export const SEND_TIMEOUT_MS = 20_000;
/** A .sending file this old belongs to a send nobody is waiting for any more. */
export const ABANDONED_MS = 60_000;
/** A message this old is not sent: the PC program has long stopped waiting for it. */
export const EXPIRE_MS = 10 * 60_000;
/** After this long without another failure, the sidecar stops calling itself failing. */
export const FAILING_MS = 10 * 60_000;
const BACKOFF_MS = 2000;
const BACKOFF_MAX_MS = 60_000;
const CONVERSATION_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;

export function stateDir(env = process.env) {
  const o = env.DASHLAMP_HOME;
  return o && o.trim() !== '' ? path.resolve(o) : path.join(os.homedir(), '.dashlamp');
}

/** The program and leading arguments of a .bat/.cmd of the form `"<path>.exe" <fixed words> %*`, else null. */
export function parseShim(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^(@?echo off|rem\b|::|setlocal\b)/i.test(l));
  if (lines.length !== 1) return null;
  const m = /^@?"([^"%]+\.exe)"((?:[ \t]+(?:"[^"%]*"|[^ \t"%&|<>^]+))*)[ \t]+%\*$/i.exec(lines[0]);
  if (!m || !path.win32.isAbsolute(m[1])) return null;
  const args = [...m[2].matchAll(/"([^"]*)"|([^ \t"]+)/g)].map((a) => a[1] ?? a[2]);
  return { file: m[1], args };
}

/** How to run agentapi, found on PATH, or null. */
export function findAgentapi(env = process.env, platform = process.platform) {
  const win = platform === 'win32';
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter);
  const names = win ? ['agentapi.exe', 'agentapi.cmd', 'agentapi.bat'] : ['agentapi'];
  for (const dir of dirs) {
    // Never the current folder: only full paths.
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const name of names) {
      const p = path.join(dir, name);
      try {
        if (!fs.statSync(p).isFile()) continue;
        if (!win || name.endsWith('.exe')) return { file: p, args: [] };
        const shim = parseShim(fs.readFileSync(p, 'utf8'));
        return shim && fs.existsSync(shim.file) ? shim : null;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** agentapi can report an error and still exit 0. */
function saysError(out) {
  try {
    const j = JSON.parse(out.trim());
    return typeof j === 'object' && j !== null && !!j.error;
  } catch {
    return false;
  }
}

/** Resolves 'sent', 'failed' (certainly not sent) or 'unknown'. */
function run(api, conversation, text, env, timeoutMs) {
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(api.file, [...api.args, 'send-message', conversation, text], { env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return resolve('failed');
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      if (out.length < 65536) out += d;
    });
    child.on('error', () => {
      clearTimeout(timer);
      resolve('failed');
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(timedOut ? 'unknown' : code === 0 && !saysError(out) ? 'sent' : 'failed');
    });
  });
}

/**
 * @param {{env?: NodeJS.ProcessEnv, clock?: () => number, timeoutMs?: number, log?: (code: string) => void}} [opts]
 */
export function createSidecar(opts = {}) {
  const env = opts.env ?? process.env;
  const clock = opts.clock ?? Date.now;
  const log = opts.log ?? (() => {});
  const home = stateDir(env);
  const root = path.join(home, 'antigravity-sidecar');
  const inbox = path.join(root, 'inbox');
  /** message path -> { at: not before, delay } */
  const retry = new Map();
  let api = null;
  let failedAt = null;
  let beatAt = -Infinity;
  let busy = false;

  function beat() {
    // The PC program makes the state folder; a PC without DashLamp gets nothing written.
    if (!fs.existsSync(home)) return;
    api = findAgentapi(env);
    beatAt = clock();
    const failing = failedAt !== null && clock() - failedAt < FAILING_MS;
    const tmp = path.join(root, `alive.${process.pid}.tmp`);
    try {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, at: Math.floor(clock() / 1000), ready: api !== null, failing }), { mode: 0o600 });
      fs.renameSync(tmp, path.join(root, 'alive.json'));
    } catch {
      log('beat_failed');
    }
  }

  function list(dir) {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  }

  function age(file) {
    try {
      return clock() - fs.statSync(file).mtimeMs;
    } catch {
      return 0;
    }
  }

  function markFailed(file, base) {
    try {
      fs.renameSync(file, `${base}.failed`);
    } catch {
      /* taken back, or marked already */
    }
  }

  async function send(dir, conversation, name) {
    const base = path.join(dir, name.slice(0, -4));
    const file = `${base}.txt`;
    const sending = `${base}.sending`;
    let text;
    let written;
    try {
      written = fs.statSync(file).mtime;
      // Claimed by renaming, so it is sent by one process and cannot be taken back half-way.
      fs.renameSync(file, sending);
      // The age of the .sending file is counted from now, not from when the message was written.
      const now = new Date(clock());
      fs.utimesSync(sending, now, now);
      text = fs.readFileSync(sending, 'utf8');
    } catch {
      return;
    }
    const result = await run(api, conversation, text, env, opts.timeoutMs ?? SEND_TIMEOUT_MS);
    if (result === 'sent') {
      fs.rmSync(sending, { force: true });
      retry.delete(file);
      failedAt = null;
      log('sent');
    } else {
      failedAt = clock();
      if (result === 'unknown') {
        markFailed(sending, base);
        log('send_unknown');
      } else {
        const delay = Math.min(BACKOFF_MAX_MS, (retry.get(file)?.delay ?? BACKOFF_MS / 2) * 2);
        retry.set(file, { at: clock() + delay, delay });
        try {
          fs.renameSync(sending, file);
          // Back to when it was written, which its place in the queue and its expiry go by.
          fs.utimesSync(file, written, written);
        } catch {
          /* gone */
        }
        log('send_failed');
      }
    }
    beat();
  }

  /** One look at the inbox. Sends at most one message per conversation, one at a time. */
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      if (clock() - beatAt >= BEAT_MS) beat();
      for (const conversation of list(inbox)) {
        if (!CONVERSATION_RE.test(conversation)) continue;
        const dir = path.join(inbox, conversation);
        const names = list(dir);
        for (const n of names) {
          const p = path.join(dir, n);
          if (n.endsWith('.sending') && age(p) > ABANDONED_MS) markFailed(p, p.slice(0, -'.sending'.length));
          else if (n.endsWith('.failed') && age(p) > 24 * 3600_000) fs.rmSync(p, { force: true });
        }
        // Oldest first; a message waiting to be retried holds back the ones after it.
        const waiting = names
          .filter((n) => n.endsWith('.txt'))
          .map((n) => ({ n, age: age(path.join(dir, n)) }))
          .sort((a, b) => b.age - a.age || (a.n < b.n ? -1 : 1));
        for (const { n, age: old } of waiting) {
          const file = path.join(dir, n);
          if (old > EXPIRE_MS) {
            markFailed(file, file.slice(0, -4));
            retry.delete(file);
            continue;
          }
          if (api !== null && (retry.get(file)?.at ?? 0) <= clock()) await send(dir, conversation, n);
          break;
        }
      }
    } catch {
      log('tick_failed');
    } finally {
      busy = false;
    }
  }

  return { tick, beat };
}

if (process.argv.includes(MARKER)) {
  const say = (code) => process.stdout.write(`dashlamp-sidecar ${code}\n`);
  process.on('uncaughtException', () => say('error'));
  process.on('unhandledRejection', () => say('error'));
  const sidecar = createSidecar({ log: say });
  const loop = () => void sidecar.tick().finally(() => setTimeout(loop, TICK_MS));
  loop();
}
