/**
 * The PC program's side of the Antigravity sidecar hand-off (adapter-antigravity/sidecar.mjs): reads
 * the sidecar's heartbeat and writes messages for it. It never starts or signals a process.
 *
 * The same local trust boundary as the listener files (listeners.ts). Only a message made from a
 * verified reply (or the "files were added" note) is ever written here.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pidAlive } from './listeners.js';

/** The heartbeat is written every 5 s; older than this and the sidecar is taken to be gone. */
export const SIDECAR_FRESH_SECONDS = 20;
/** A message goes to agentapi on a command line, which Windows limits to 32,767 characters. */
const MAX_MESSAGE_CHARS = 30_000;
export const CONVERSATION_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;
const SLOT_RE = /^[0-9a-f]{32}$/;

/** Only the app runs sidecars; its conversations are under .gemini/antigravity (not -ide or -cli). */
export function isAppTranscript(file: unknown): boolean {
  return typeof file === 'string' && /[\\/]\.gemini[\\/]antigravity[\\/]brain[\\/]/i.test(file);
}

export interface SidecarBeat {
  pid: number;
  ready: boolean;
  failing: boolean;
}

/** One id per answerable moment of a conversation: it changes at each stop and each delivery. */
export function sidecarSlot(conversation: string, seq: number): string {
  return createHash('sha256').update(`antigravity-sidecar|${conversation}|${seq}`).digest('hex').slice(0, 32);
}

export class SidecarFiles {
  constructor(
    private readonly home: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** The heartbeat of a running sidecar, or null (none, damaged, process gone, or not written lately). */
  beat(): SidecarBeat | null {
    const file = path.join(this.home, 'antigravity-sidecar', 'alive.json');
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > 4096 || this.clock() - st.mtimeMs > SIDECAR_FRESH_SECONDS * 1000) return null;
      const j: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof j !== 'object' || j === null) return null;
      const o = j as Record<string, unknown>;
      if (typeof o.pid !== 'number' || !Number.isInteger(o.pid) || o.pid <= 0 || !pidAlive(o.pid)) return null;
      return { pid: o.pid, ready: o.ready === true, failing: o.failing === true };
    } catch {
      return null;
    }
  }

  private base(conversation: string, slot: string): string | null {
    if (!CONVERSATION_ID_RE.test(conversation) || !SLOT_RE.test(slot)) return null;
    return path.join(this.home, 'antigravity-sidecar', 'inbox', conversation, slot);
  }

  /** Writes a message under a temporary name and renames it into place. False if it could not be written. */
  deliver(conversation: string, slot: string, text: string): boolean {
    const base = this.base(conversation, slot);
    if (!base) return false;
    const tmp = `${base}.${randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(base), { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, text.slice(0, MAX_MESSAGE_CHARS), { mode: 0o600 });
      fs.renameSync(tmp, `${base}.txt`);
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

  /** True while the message is waiting or being sent. */
  pending(conversation: string, slot: string): boolean {
    const base = this.base(conversation, slot);
    return !!base && (fs.existsSync(`${base}.txt`) || fs.existsSync(`${base}.sending`));
  }

  /** True, once, when the sidecar gave up on this message. */
  takeFailed(conversation: string, slot: string): boolean {
    const base = this.base(conversation, slot);
    if (!base || !fs.existsSync(`${base}.failed`)) return false;
    this.remove(`${base}.failed`);
    return true;
  }

  /** Takes a waiting message back. False when it is being sent right now and cannot be. */
  withdraw(conversation: string, slot: string): boolean {
    const base = this.base(conversation, slot);
    if (!base) return true;
    this.remove(`${base}.txt`);
    return !fs.existsSync(`${base}.sending`);
  }

  private remove(file: string): void {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* ignore */
    }
  }
}
