#!/usr/bin/env node
// DashLamp hook for Claude Code.
//
// Usage (registered by install.mjs, never typed by hand):
//   node hook.mjs <Event> [--mode block|rewake] [--max-wait <seconds>]
//
// Reads the hook payload from stdin, hands it to the local DashLamp companion over its pipe,
// waits for one answer and prints exactly what Claude Code expects for that event.
//
// Rules this file keeps:
// - A run with nobody at it (see unattended) is left completely alone.
// - Node built-ins only, so it starts fast.
// - Fail open: if the companion is not running, does not answer, or answers something that
//   does not fit the event, exit 0 and print nothing. Claude Code then behaves as if no hook ran.
// - Never print partial JSON: the whole output is built first and written in one call.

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
/** Claude Code caps hook context at 10,000 characters; stay well under it. */
const MAX_CONTEXT_CHARS = 9000;

/** How long to wait for the companion's answer after sending, per event (ms). */
const RESPONSE_BUDGET_MS = {
  SessionStart: 3000,
  UserPromptSubmit: 3000,
  Notification: 1000,
  SessionEnd: 800,
};

let finished = false;

function finish(code, out, err) {
  if (finished) return;
  finished = true;
  // Writes to pipes can be asynchronous on Windows; exit only once both have flushed.
  const writeAll = (stream, text, next) => {
    if (!text) return next();
    try {
      stream.write(text, () => next());
    } catch {
      next();
    }
  };
  writeAll(process.stderr, err, () => writeAll(process.stdout, out, () => process.exit(code)));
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
  const home = process.env.DASHLAMP_HOME || path.join(os.homedir(), '.dashlamp');
  if (process.platform !== 'win32') return path.join(home, 'companion.sock');
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(home, 'pipe-name.json'), 'utf8'));
    const name = stored && typeof stored === 'object' ? stored.name : undefined;
    return typeof name === 'string' && PIPE_NAME_RE.test(name) ? `\\\\.\\pipe\\${name}` : null;
  } catch {
    return null;
  }
}

/**
 * True for a Claude Code run with nobody at it: print mode (`claude -p`), piped input, a tool or SDK
 * that starts Claude by itself. Claude Code tells every hook which it is in
 * CLAUDE_CODE_SESSION_ATTENDED ("0" for these, "1" in a terminal or an editor panel), and sets it
 * afresh for a child process, so a run started by a session does not inherit that session's "1".
 * Measured December 23, 2026 with Claude Code 2.1.358. Where the variable is missing, an "sdk-"
 * entry point means the same.
 *
 * A long-lived print-mode session looks exactly like a one-shot to a hook, so a host that wants such
 * a session connected says so with DASHLAMP_CONNECT=1.
 */
function unattended(env) {
  if (env.DASHLAMP_CONNECT === '1') return false;
  const attended = env.CLAUDE_CODE_SESSION_ATTENDED;
  if (attended !== undefined && attended !== '') return attended === '0';
  return String(env.CLAUDE_CODE_ENTRYPOINT ?? '').startsWith('sdk-');
}

function parseArgs(argv) {
  const out = { event: argv[0] || '', mode: 'block', maxWaitSeconds: DEFAULT_MAX_WAIT_SECONDS };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) {
      const m = argv[++i];
      // 'listen': a standing listener (a separate program) does the waiting; this hook only reports the stop.
      out.mode = m === 'rewake' || m === 'listen' ? m : 'block';
    }
    else if (a === '--max-wait' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n > 0) out.maxWaitSeconds = n;
    }
  }
  return out;
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Turns the companion's answer into Claude Code's output. Returns null to print nothing. */
function render(event, mode, payload, result) {
  if (!isPlainObject(result) || result.t !== 'result') return null;
  const action = result.action;
  if (action === 'pass') return { code: 0 };

  if (event === 'SessionStart' || event === 'UserPromptSubmit') {
    if (action !== 'context' || typeof result.text !== 'string' || result.text.length === 0) return null;
    const text = result.text.slice(0, MAX_CONTEXT_CHARS);
    return {
      code: 0,
      out: JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }),
    };
  }

  if (event === 'Stop') {
    if (mode === 'listen') return { code: 0 };
    if (action !== 'continue' || typeof result.text !== 'string' || result.text.length === 0) return null;
    // Background (asyncRewake) registration: exit 2 wakes the idle session; stderr is shown to Claude.
    if (mode === 'rewake') return { code: 2, err: result.text };
    return { code: 0, out: JSON.stringify({ decision: 'block', reason: result.text }) };
  }

  if (event === 'PermissionRequest') {
    if (action !== 'permission') return null;
    if (result.behavior === 'allow') {
      return {
        code: 0,
        out: JSON.stringify({
          hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
        }),
      };
    }
    if (result.behavior === 'deny') {
      const decision = { behavior: 'deny', interrupt: false };
      if (typeof result.message === 'string' && result.message.length > 0) decision.message = result.message;
      return {
        code: 0,
        out: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }),
      };
    }
    return null;
  }

  // A question box. Claude Code asks permission for it like for any tool (PermissionRequest), and
  // shows the box at the desk at the same moment. Allowing it with the answers filled in answers
  // it; Claude Code then closes the box at the desk. Tried with the real program, December 19, 2026.
  if (event === 'AskUserQuestion') {
    if (action !== 'answers' || !isPlainObject(result.answers)) return null;
    const answers = {};
    for (const [k, v] of Object.entries(result.answers)) {
      if (typeof v !== 'string') return null;
      answers[k] = v;
    }
    const toolInput = isPlainObject(payload.tool_input) ? payload.tool_input : {};
    if (!Array.isArray(toolInput.questions)) return null;
    // updatedInput replaces the whole input, so the original questions go back with the answers.
    return {
      code: 0,
      out: JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'allow', updatedInput: { ...toolInput, answers } },
        },
      }),
    };
  }

  // Notification, SessionEnd: status only, nothing to print.
  return { code: 0 };
}

function readStdinJson() {
  return new Promise((resolve) => {
    let raw = '';
    let settled = false;
    const settle = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const tryParse = () => {
      try {
        const v = JSON.parse(raw);
        return isPlainObject(v) ? v : undefined;
      } catch {
        return undefined;
      }
    };
    const timer = setTimeout(() => settle(tryParse() ?? null), STDIN_BUDGET_MS);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      raw += chunk;
    });
    process.stdin.on('end', () => settle(tryParse() ?? null));
    process.stdin.on('error', () => settle(null));
  });
}

function main() {
  // Before anything else: no pipe, no session listed, nothing held, nothing printed.
  if (unattended(process.env)) return finish(0);
  const args = parseArgs(process.argv.slice(2));
  const known = ['SessionStart', 'UserPromptSubmit', 'Stop', 'PermissionRequest', 'PreToolUse', 'AskUserQuestion', 'Notification', 'SessionEnd'];
  if (!known.includes(args.event)) return finish(0);

  // Start connecting while stdin is still being read; if the companion is not there, leave at once.
  const pipe = pipePath();
  if (!pipe) return finish(0);
  const sock = net.createConnection(pipe);
  let connected = false;
  const connectTimer = setTimeout(() => {
    if (!connected) {
      sock.destroy();
      finish(0);
    }
  }, CONNECT_BUDGET_MS);
  sock.on('error', () => finish(0));
  sock.on('close', () => finish(0));
  const connectedP = new Promise((resolve) =>
    sock.once('connect', () => {
      connected = true;
      clearTimeout(connectTimer);
      resolve();
    }),
  );

  Promise.all([readStdinJson(), connectedP]).then(([payload]) => {
    if (finished) return;
    if (!payload) return finish(0);

    // An installation from before December 19, 2026 also registered PreToolUse for question boxes.
    // That hook ran before the box was shown at the desk, so only one place could answer. It now
    // does nothing; the PermissionRequest hook below handles questions.
    if (args.event === 'PreToolUse') return finish(0);
    let event = args.event;
    if (event === 'PermissionRequest' && payload.tool_name === 'AskUserQuestion') event = 'AskUserQuestion';

    const request = { t: 'hook', adapter: 'claude-code', event, payload };
    if (event === 'Stop') request.mode = args.mode;

    const budget = event === 'Stop' && args.mode === 'listen' ? 3000 : (RESPONSE_BUDGET_MS[event] ?? Math.floor(args.maxWaitSeconds * 1000));
    setTimeout(() => {
      sock.destroy();
      finish(0);
    }, budget).unref();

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
      let result;
      try {
        result = JSON.parse(buf.slice(0, nl));
      } catch {
        sock.destroy();
        return finish(0);
      }
      const rendered = render(event, args.mode, payload, result);
      if (!rendered) finish(0);
      else finish(rendered.code, rendered.out, rendered.err);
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
