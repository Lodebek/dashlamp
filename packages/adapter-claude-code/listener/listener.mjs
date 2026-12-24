#!/usr/bin/env node
// DashLamp standing listener, fallback for any platform with Node (about 44 MB while idle; the
// compiled Windows listener and the POSIX sh listener are far lighter). Protocol: ../PROTOCOL.md.
//   node listener.mjs <home>     hook JSON on stdin; exits 0 (nothing to do) or 2 (delivery on stderr)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX = 65536;
const FRESH_MS = 120_000;
const BEAT_MS = 30_000;
const SESSION_RE = /^[0-9a-fA-F-]{1,64}$/;

function readStdin() {
  const buf = Buffer.alloc(MAX);
  let n = 0;
  try {
    for (;;) {
      const r = fs.readSync(0, buf, n, MAX - n, null);
      if (r <= 0 || n + r >= MAX) {
        n += Math.max(r, 0);
        break;
      }
      n += r;
    }
  } catch {
    /* end of input */
  }
  return buf.subarray(0, n).toString('utf8');
}

function alive(reg) {
  try {
    if (Date.now() - fs.statSync(reg).mtimeMs > FRESH_MS) return false;
    const { pid } = JSON.parse(fs.readFileSync(reg, 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return !!e && e.code === 'EPERM'; // exists, owned by someone else
  }
}

function slotOf(reg) {
  try {
    return JSON.parse(fs.readFileSync(reg, 'utf8')).slot ?? null;
  } catch {
    return null;
  }
}

/** A run with nobody at it (../hook.mjs, unattended). Waiting here would stop it from finishing. */
function unattended(env) {
  const attended = env.CLAUDE_CODE_SESSION_ATTENDED;
  if (attended !== undefined && attended !== '') return attended === '0';
  return String(env.CLAUDE_CODE_ENTRYPOINT ?? '').startsWith('sdk-');
}

function main() {
  if (unattended(process.env)) return process.exit(0);
  const home = process.argv[2];
  if (!home || !fs.existsSync(home) || !fs.statSync(home).isDirectory()) return process.exit(0);
  let sid;
  try {
    sid = JSON.parse(readStdin()).session_id;
  } catch {
    return process.exit(0);
  }
  if (typeof sid !== 'string' || !SESSION_RE.test(sid)) return process.exit(0);

  const dir = path.join(home, 'listeners');
  const box = path.join(home, 'inbox', sid);
  const reg = path.join(dir, `${sid}.json`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(box, { recursive: true, mode: 0o700 });
  } catch {
    return process.exit(0);
  }
  if (fs.existsSync(reg) && alive(reg)) {
    try {
      if (JSON.parse(fs.readFileSync(reg, 'utf8')).pid !== process.pid) return process.exit(0);
    } catch {
      /* unreadable: take over */
    }
  }
  const slot = crypto.randomBytes(16).toString('hex');
  const started = String(Date.now());
  const register = () => {
    const tmp = `${reg}.tmp${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, start: started, slot, at: Math.floor(Date.now() / 1000) }), { mode: 0o600 });
    fs.renameSync(tmp, reg);
  };
  register();
  const delivery = path.join(box, `${slot}.txt`);
  let lastBeat = Date.now();

  setInterval(() => {
    try {
      if (!fs.existsSync(home)) return process.exit(0);
      if (fs.existsSync(delivery)) {
        const fd = fs.openSync(delivery, 'r');
        const buf = Buffer.alloc(MAX);
        const n = fs.readSync(fd, buf, 0, MAX, 0);
        fs.closeSync(fd);
        fs.rmSync(delivery, { force: true });
        if (slotOf(reg) === slot) fs.rmSync(reg, { force: true });
        fs.writeSync(2, buf, 0, n);
        return process.exit(2);
      }
      if (!fs.existsSync(reg)) {
        register();
        lastBeat = Date.now();
      } else {
        const now = slotOf(reg);
        if (now !== null && now !== slot) return process.exit(0);
        if (Date.now() - lastBeat >= BEAT_MS) {
          fs.utimesSync(reg, new Date(), new Date());
          lastBeat = Date.now();
        }
      }
    } catch {
      /* try again next second */
    }
  }, 1000);
}

main();
