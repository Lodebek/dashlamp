/**
 * The PC program's side of the listener file protocol (adapter-claude-code/listener/PROTOCOL.md).
 *
 * A standing listener is a tiny program, one per open session, that does not talk to this program.
 * It registers in `listeners/<session>.json` and waits for `inbox/<session>/<slot>.txt`. This file
 * reads registrations and writes deliveries; it never starts or signals a process.
 *
 * Local trust boundary: both folders sit in the person's own state folder with the same protection
 * as the PC token. Another program running as the same user could write a delivery file, and could
 * just as well type into the session's window; that is outside what DashLamp defends against. A
 * session id or slot is checked against a strict pattern before it becomes part of a file name, so
 * no path built here can leave the two folders.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SESSION_ID_RE = /^[0-9a-fA-F-]{1,64}$/;
export const SLOT_RE = /^[0-9a-f]{32}$/;
/** A registration whose file has not been touched for this long is dead, whatever its process id says. */
export const FRESH_SECONDS = 120;
export const MAX_DELIVERY_BYTES = 65536;
const MAX_REGISTRATION_BYTES = 4096;

export interface Registration {
  /** The tool's own session id (the file name). */
  session: string;
  pid: number;
  slot: string;
  at: number;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class ListenerFiles {
  constructor(
    private readonly home: string,
    private readonly clock: () => number = Date.now,
  ) {}

  private regPath(session: string): string {
    return path.join(this.home, 'listeners', `${session}.json`);
  }

  private inbox(session: string): string {
    return path.join(this.home, 'inbox', session);
  }

  /** A listener registered for this session and left its file, whether or not it still runs. */
  everRegistered(session: string): boolean {
    return SESSION_ID_RE.test(session) && fs.existsSync(this.regPath(session));
  }

  /** The live registration for a session, or null (none, damaged, process gone, or not touched lately). */
  read(session: string): Registration | null {
    if (!SESSION_ID_RE.test(session)) return null;
    const file = this.regPath(session);
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_REGISTRATION_BYTES) return null;
      if (this.clock() - st.mtimeMs > FRESH_SECONDS * 1000) return null;
      const j: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof j !== 'object' || j === null) return null;
      const o = j as Record<string, unknown>;
      if (typeof o.pid !== 'number' || !Number.isInteger(o.pid) || o.pid <= 0) return null;
      if (typeof o.slot !== 'string' || !SLOT_RE.test(o.slot)) return null;
      if (!pidAlive(o.pid)) return null;
      return { session, pid: o.pid, slot: o.slot, at: typeof o.at === 'number' ? o.at : 0 };
    } catch {
      return null;
    }
  }

  /** Writes a delivery under a temporary name and renames it into place. False if it could not be written. */
  deliver(session: string, slot: string, text: string): boolean {
    if (!SESSION_ID_RE.test(session) || !SLOT_RE.test(slot)) return false;
    const bytes = Buffer.from(text, 'utf8');
    // Never split a character: cut at a boundary at or under the limit.
    let end = Math.min(bytes.length, MAX_DELIVERY_BYTES);
    while (end > 0 && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    const dir = this.inbox(session);
    const tmp = path.join(dir, `${slot}.${randomBytes(4).toString('hex')}.tmp`);
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, bytes.subarray(0, end), { mode: 0o600 });
      fs.renameSync(tmp, path.join(dir, `${slot}.txt`));
      return true;
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* ignore */
      }
      return false;
    }
  }

  /** True while the delivery for this slot is still waiting to be picked up. */
  pending(session: string, slot: string): boolean {
    if (!SESSION_ID_RE.test(session) || !SLOT_RE.test(slot)) return false;
    return fs.existsSync(path.join(this.inbox(session), `${slot}.txt`));
  }

  /** Takes an unconsumed delivery back. */
  withdraw(session: string, slot: string): void {
    if (!SESSION_ID_RE.test(session) || !SLOT_RE.test(slot)) return;
    try {
      fs.rmSync(path.join(this.inbox(session), `${slot}.txt`), { force: true });
    } catch {
      /* ignore */
    }
  }
}

/** The id a phone signs for a session's current listener: a UUID made from the slot, so one slot is one id. */
export function slotWaitId(session: string, slot: string): string {
  const h = createHash('sha256').update(`listener-slot|${session}|${slot}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
