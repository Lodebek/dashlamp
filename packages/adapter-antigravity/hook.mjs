#!/usr/bin/env node
// DashLamp hook for Google Antigravity.
//
// Usage: node hook.mjs <SessionStart|Stop> [--max-wait <seconds>]
// Registered by install.mjs; on Windows through a small .cmd file beside this one, because how
// Antigravity calls cmd.exe is not documented (see install.mjs).
//
// What a phone can do here: answer an agent that stopped. On a verified reply the companion
// answers `continue` and this prints {"decision":"continue","reason":"<text>"}: the docs say that
// re-enters the agent's loop with `reason` added as a system message. Everything else prints
// nothing and exits 0, which lets the agent stop.
//
// Not built: allow or deny from the phone. Antigravity's PreToolUse hook can answer allow, deny,
// ask and more, but it fires on every tool call, not only when a permission prompt would show, and
// there is no "waiting for permission" event. Holding it for a phone would stall every call, so it
// is not registered.
//
// The Stop payload goes to the companion whole, and the companion decides what a phone may answer
// (packages/companion/src/normalize.ts and daemon.ts). Not offered: a stop with fullyIdle: false
// (background commands still running), one Antigravity ended at its own cap on hook continuations
// (terminationReason MAX_FORCED_INVOCATIONS), one the person cancelled (USER_CANCELED). A stop with
// continuationActive: true (the turn was already continued by a Stop hook) is offered like any
// other, so a conversation can go on from the phone. It cannot loop by itself: the companion
// answers `continue` only with a new reply signed on the phone for that very stop, each reply is
// accepted once, and a stop nobody answers ends in "no output" when the wait runs out.
//
// Confirmed by the docs (antigravity.google/docs/hooks, read 2026-12-20): the event names, the
// camelCase payload, the continue output, cmd.exe on Windows, fail open on a non-zero exit, a
// timeout or bad JSON. Not yet seen in the real tool: any of it at run time. See README.md.
//
// Shape capture: each call also appends one line to <state folder>/debug/antigravity-payload-shapes.jsonl
// with the event, the payload's key names and each value's type and length. Never a value. At most
// 200 lines and 64 KB (oldest dropped). Only when the state folder already exists. See README.md.
//
// Node built-ins only. Fails open on every error.

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/** A stored pipe name, as the companion writes it: dashlamp-<user>-<32 hex>. */
const PIPE_NAME_RE = /^dashlamp-[A-Za-z0-9._-]{1,64}-[0-9a-f]{32}$/;
const CONNECT_BUDGET_MS = 300;
const STDIN_BUDGET_MS = 5000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEFAULT_MAX_WAIT_SECONDS = 3580;
const RESPONSE_BUDGET_MS = { SessionStart: 3000 };

const SHAPE_MAX_LINES = 200;
const SHAPE_MAX_BYTES = 64 * 1024;
const SHAPE_MAX_KEYS = 40;

let finished = false;

function finish(code, out) {
  if (finished) return;
  finished = true;
  if (!out) return process.exit(code);
  try {
    process.stdout.write(out, () => process.exit(code));
  } catch {
    process.exit(code);
  }
}

function stateFolder() {
  return process.env.DASHLAMP_HOME || path.join(os.homedir(), '.dashlamp');
}

/** A value's type and size, and nothing of the value itself. */
function shapeOf(v) {
  if (v === null) return { type: 'null' };
  if (typeof v === 'string') return { type: 'string', length: v.length };
  if (Array.isArray(v)) return { type: 'array', length: v.length };
  if (typeof v === 'object') return { type: 'object', length: Object.keys(v).length };
  return { type: typeof v };
}

/** Records which fields a real payload carries (see the top of this file). Never throws. */
function captureShape(event, payload) {
  try {
    if (!payload) return;
    const home = stateFolder();
    if (!fs.statSync(home).isDirectory()) return;
    const dir = path.join(home, 'debug');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'antigravity-payload-shapes.jsonl');
    const keys = {};
    for (const k of Object.keys(payload).slice(0, SHAPE_MAX_KEYS)) {
      // A key that does not look like a field name could be content, so only its length is kept.
      const name = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) ? k : `(key of length ${k.length})`;
      keys[name] = shapeOf(payload[k]);
    }
    const line = JSON.stringify({ event, keys });
    let lines = [];
    try {
      if (fs.statSync(file).size <= SHAPE_MAX_BYTES) lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    } catch {
      lines = [];
    }
    lines.push(line);
    lines = lines.slice(-SHAPE_MAX_LINES);
    while (lines.length && Buffer.byteLength(lines.join('\n') + '\n') > SHAPE_MAX_BYTES) lines.shift();
    fs.writeFileSync(file, lines.length ? lines.join('\n') + '\n' : '');
  } catch {
    /* fail open: this is only a diagnostic */
  }
}

/**
 * Same rule as the companion's pipePath() (packages/companion/src/paths.ts). Keep the two in step.
 * On Windows the pipe name is random, chosen by the companion on its first start and stored in
 * pipe-name.json in its state folder, so a process that cannot read that folder (another user's)
 * cannot find the pipe or create it first to read and answer hook requests. A process running as
 * this same user can still read the file. Null when there is no valid file: no companion has started
 * here, so fail open. One small synchronous read; it adds well under a millisecond to start-up.
 */
function pipePath() {
  const override = process.env.DASHLAMP_PIPE;
  if (override) return override;
  const home = stateFolder();
  if (process.platform !== 'win32') return path.join(home, 'companion.sock');
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(home, 'pipe-name.json'), 'utf8'));
    const name = stored && typeof stored === 'object' ? stored.name : undefined;
    return typeof name === 'string' && PIPE_NAME_RE.test(name) ? `\\\\.\\pipe\\${name}` : null;
  } catch {
    return null;
  }
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function render(event, result) {
  if (event !== 'Stop') return null;
  if (!isPlainObject(result) || result.t !== 'result') return null;
  if (result.action !== 'continue' || typeof result.text !== 'string' || result.text.length === 0) return null;
  return JSON.stringify({ decision: 'continue', reason: result.text });
}

function readStdinJson() {
  return new Promise((resolve) => {
    let raw = '';
    let settled = false;
    const parse = () => {
      try {
        const v = JSON.parse(raw);
        return isPlainObject(v) ? v : null;
      } catch {
        return null;
      }
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(parse());
    };
    const timer = setTimeout(settle, STDIN_BUDGET_MS);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => {
      raw += c;
    });
    process.stdin.on('end', settle);
    process.stdin.on('error', settle);
  });
}

function main() {
  const argv = process.argv.slice(2);
  const event = argv[0];
  if (event !== 'Stop' && event !== 'SessionStart') return finish(0);
  let maxWait = DEFAULT_MAX_WAIT_SECONDS;
  const i = argv.indexOf('--max-wait');
  if (i !== -1 && Number(argv[i + 1]) > 0) maxWait = Number(argv[i + 1]);

  // Read at once, so the payload's shape is recorded even when no companion is running.
  const payloadP = readStdinJson().then((payload) => {
    captureShape(event, payload);
    return payload;
  });
  const giveUp = () => payloadP.then(() => finish(0));

  const pipe = pipePath();
  if (!pipe) return giveUp();
  const sock = net.createConnection(pipe);
  let connected = false;
  const connectTimer = setTimeout(() => {
    if (!connected) {
      sock.destroy();
      giveUp();
    }
  }, CONNECT_BUDGET_MS);
  sock.on('error', giveUp);
  sock.on('close', giveUp);
  const connectedP = new Promise((resolve) =>
    sock.once('connect', () => {
      connected = true;
      clearTimeout(connectTimer);
      resolve();
    }),
  );

  Promise.all([payloadP, connectedP]).then(([payload]) => {
    if (finished) return;
    if (!payload) return finish(0);
    const request = { t: 'hook', adapter: 'antigravity', event, payload };
    if (event === 'Stop') request.mode = 'block';

    setTimeout(() => {
      sock.destroy();
      finish(0);
    }, RESPONSE_BUDGET_MS[event] ?? Math.floor(maxWait * 1000)).unref();

    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > MAX_RESPONSE_BYTES) {
        sock.destroy();
        return finish(0);
      }
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      let result = null;
      try {
        result = JSON.parse(buf.slice(0, nl));
      } catch {
        result = null;
      }
      finish(0, render(event, result) ?? undefined);
      sock.destroy();
    });
    try {
      sock.write(JSON.stringify(request) + '\n');
    } catch {
      finish(0);
    }
  });
}

try {
  main();
} catch {
  finish(0);
}
