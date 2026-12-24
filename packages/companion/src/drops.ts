/**
 * Files added by one of the person's devices (core drop.ts).
 *
 * Everything is decided here, on the PC. The server says only that a send is waiting. The signed
 * message is opened with this PC's key and verified against a device trusted on this PC; every
 * chunk is opened, joined and hashed in a temporary folder; and only when all of it matches what
 * was signed is anything written into the session's folder, inside dashlamp-inbox, never over a
 * file that is there. Any failure writes nothing. Nothing here logs a file name or its contents.
 */
import { unlockRefusal } from './locks.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DROP_FOLDER,
  dropChunkContext,
  dropMessageContext,
  filePartLength,
  filePartsOf,
  filesAddedText,
  isUuid,
  MAX_CLOCK_SKEW_SECONDS,
  MAX_DROP_REQUESTS_PER_SYNC,
  openSealed,
  openSealedBytes,
  verifyFileDrop,
  type DropRefusal,
  type DropRequest,
  type FileDrop,
} from '@dashlamp/core';
import { isPlainObject, readJsonFile, writeJsonAtomic } from './fsutil.js';
import { errorCode, type Logger } from './log.js';
import { realFolder } from './made-files.js';
import { statePath } from './paths.js';
import type { PcKeys } from './pckeys.js';
import type { ReplayCache, SessionRecord, TrustStore } from './stores.js';

const KEEP_SECONDS = 7 * 24 * 3600;

/** What the device is told. `held`: the session is busy and hears about the files when it stops. */
export type DropAnswer = { result: 'added'; held?: true } | { result: 'refused'; reason: DropRefusal; file?: number };

/** The cloud calls, already bound to this PC's token. */
export interface DropCalls {
  get(requestId: string): Promise<Record<string, unknown>>;
  chunk(requestId: string, file: number, part: number): Promise<Record<string, unknown>>;
  done(requestId: string, answer: DropAnswer): Promise<void>;
}

export interface DropsHost {
  home: string;
  trust: TrustStore;
  replay: ReplayCache;
  log: Logger;
  /** Milliseconds since the epoch. */
  clock: () => number;
  keys(): Promise<PcKeys | null>;
  session(sessionId: string): SessionRecord | undefined;
  /** Whether the session can still be told something, the same way a reply would reach it. */
  canTell(s: SessionRecord): boolean;
  /** Tells the session. True: it is busy and hears it when it stops. */
  tell(s: SessionRecord, deviceName: string, text: string): boolean;
}

/** A refusal that ends the send. Anything else thrown is passing, and the send is tried again. */
class Refused extends Error {
  constructor(
    readonly reason: DropRefusal,
    readonly file?: number,
  ) {
    super(reason);
  }
}

export function readDropRequest(v: unknown): DropRequest | null {
  if (!isPlainObject(v) || !isUuid(v.request_id) || !isUuid(v.session_id)) return null;
  return { request_id: v.request_id, session_id: v.session_id };
}

/** `name`, then `name (2)`, `name (3)` with the number before the ending. */
function numbered(name: string, n: number): string {
  if (n === 1) return name;
  const ext = path.extname(name);
  return `${name.slice(0, name.length - ext.length)} (${n})${ext}`;
}

function stamp(ms: number): string {
  const d = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
}

const taken = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'EEXIST';

/**
 * Puts verified files, waiting in a temporary folder, into the session folder's inbox. Returns their
 * paths relative to the session folder. On any failure what this call wrote is removed.
 */
export async function placeFiles(folder: string, files: readonly { temp: string; name: string }[], nowMs: number): Promise<string[]> {
  const root = await realFolder(folder);
  if (!root) throw new Refused('folder_unusable');
  const inbox = path.join(root, DROP_FOLDER);
  try {
    await fs.promises.mkdir(inbox);
  } catch (e) {
    if (!taken(e)) throw new Refused('write_failed');
  }
  // A link or junction here would put the files somewhere else.
  const st = await fs.promises.lstat(inbox);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Refused('folder_unusable');
  const written: string[] = [];
  let dir = '';
  try {
    try {
      await fs.promises.writeFile(path.join(inbox, '.gitignore'), '*\n', { flag: 'wx' });
    } catch (e) {
      if (!taken(e)) throw e;
    }
    const base = stamp(nowMs);
    for (let n = 1; !dir; n++) {
      const candidate = path.join(inbox, n === 1 ? base : `${base} (${n})`);
      try {
        await fs.promises.mkdir(candidate);
        dir = candidate;
      } catch (e) {
        if (!taken(e) || n > 50) throw e;
      }
    }
    for (const f of files) {
      for (let n = 1; ; n++) {
        const dest = path.join(dir, numbered(f.name, n));
        try {
          // A link puts the whole file there at once and never over another; a copy where links cannot be made.
          await fs.promises.link(f.temp, dest).catch(async (e) => {
            if (taken(e)) throw e;
            await fs.promises.copyFile(f.temp, dest, fs.constants.COPYFILE_EXCL);
          });
          written.push(dest);
          break;
        } catch (e) {
          if (!taken(e) || n > 100) throw e;
        }
      }
    }
    return written.map((w) => path.relative(root, w).split(path.sep).join('/'));
  } catch {
    for (const w of written) await fs.promises.rm(w, { force: true }).catch(() => undefined);
    if (dir) await fs.promises.rmdir(dir).catch(() => undefined);
    throw new Refused('write_failed');
  }
}

export class Drops {
  private outcomes: Record<string, { answer: DropAnswer; at: number }>;
  private chain: Promise<void> = Promise.resolve();
  private readonly busy = new Set<string>();

  constructor(private readonly host: DropsHost) {
    const r = readJsonFile(statePath(host.home, 'drops'));
    const v = r.status === 'ok' && isPlainObject(r.value) ? r.value.outcomes : null;
    this.outcomes = isPlainObject(v) ? (v as Drops['outcomes']) : {};
    // Whatever a stopped program left half assembled.
    fs.rmSync(this.tempRoot(), { recursive: true, force: true });
  }

  private tempRoot(): string {
    return path.join(this.host.home, 'incoming');
  }

  /** Takes in the waiting sends one at a time. A send listed again while it is being handled is ignored. */
  handle(requests: readonly unknown[], calls: DropCalls): Promise<void> {
    for (const raw of requests.slice(0, MAX_DROP_REQUESTS_PER_SYNC)) {
      const request = readDropRequest(raw);
      if (!request || this.busy.has(request.request_id)) continue;
      this.busy.add(request.request_id);
      const run = async (): Promise<void> => {
        try {
          await this.one(request, calls);
        } catch (e) {
          this.host.log.warn('add_files_not_finished', { request_id: request.request_id, code: errorCode(e) });
        } finally {
          this.busy.delete(request.request_id);
        }
      };
      this.chain = this.chain.then(run, run);
    }
    return this.chain;
  }

  private remember(requestId: string, answer: DropAnswer): void {
    const now = Math.floor(this.host.clock() / 1000);
    for (const [id, o] of Object.entries(this.outcomes)) if (now - o.at > KEEP_SECONDS) delete this.outcomes[id];
    this.outcomes[requestId] = { answer, at: now };
    writeJsonAtomic(statePath(this.host.home, 'drops'), { v: 1, outcomes: this.outcomes });
  }

  private async one(request: DropRequest, calls: DropCalls): Promise<void> {
    const id = request.request_id;
    const known = this.outcomes[id];
    if (known) return calls.done(id, known.answer);
    let answer: DropAnswer;
    // A refusal before the signature has verified is answered but not remembered: it must not be
    // able to take the place of the answer to a real send with the same id.
    let proven = false;
    const temp = path.join(this.tempRoot(), id);
    try {
      answer = await this.add(request, calls, temp, () => (proven = true));
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      this.host.log.warn('add_files_refused', { request_id: id, reason: e.reason });
      answer = { result: 'refused', reason: e.reason, ...(e.file === undefined ? {} : { file: e.file }) };
    } finally {
      await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => undefined);
    }
    if (proven) this.remember(id, answer);
    await calls.done(id, answer);
  }

  private async add(request: DropRequest, calls: DropCalls, temp: string, verified: () => void): Promise<DropAnswer> {
    const { host } = this;
    const id = request.request_id;
    const got = await calls.get(id);
    const keys = await host.keys();
    const pcDeviceId = typeof got.pc_device_id === 'string' ? got.pc_device_id : '';
    if (!keys) throw new Refused('sealed_for_other_keys');
    const at = { pc_device_id: pcDeviceId, session_id: request.session_id, request_id: id };
    let signed: unknown;
    try {
      signed = JSON.parse(await openSealed(got.sealed, pcDeviceId, keys.openingKey, dropMessageContext(at)));
    } catch {
      throw new Refused('sealed_for_other_keys');
    }
    const inner = isPlainObject(signed) && isPlainObject(signed.drop) ? signed.drop : null;
    if (!inner || inner.request_id !== id || inner.session_id !== request.session_id) throw new Refused('malformed');
    const checked = await verifyFileDrop(signed, {
      pcDeviceId,
      now: Math.floor(host.clock() / 1000),
      trustedDevices: (device) => {
        const d = host.trust.get(device);
        return d ? { jwk: d.jwk, revoked: d.revoked === true } : undefined;
      },
      hasSeenRequestId: (x) => host.replay.has(x),
      session: (sessionId) => {
        const s = host.session(sessionId);
        return s ? (host.canTell(s) ? 'open' : 'closed') : undefined;
      },
    });
    if (!checked.ok) throw new Refused(checked.reason, checked.file);
    verified();
    const drop: FileDrop = checked.drop;
    if (await unlockRefusal(host.trust, drop.device_id, isPlainObject(signed) ? signed.proof : undefined, Math.floor(host.clock() / 1000))) throw new Refused('not_unlocked');
    // A replay cache that cannot be read cannot say what has been seen.
    if (host.replay.corrupt) throw new Refused('replayed');
    const session = host.session(drop.session_id)!;
    if (!session.folder) throw new Refused('folder_unusable');

    // Exactly the chunks that were signed for: none missing, none extra, none twice.
    const expected = new Set<string>();
    drop.files.forEach((f, i) => {
      for (let part = 0; part < filePartsOf(f.size); part++) expected.add(`${i}.${part}`);
    });
    const listed = Array.isArray(got.chunks) ? got.chunks : [];
    const have = new Set(listed.map((c) => (isPlainObject(c) ? `${String(c.file)}.${String(c.part)}` : '')));
    if (listed.length !== expected.size || have.size !== expected.size || [...expected].some((k) => !have.has(k))) throw new Refused('wrong_files');

    await fs.promises.mkdir(temp, { recursive: true, mode: 0o700 });
    const ready: { temp: string; name: string }[] = [];
    for (const [i, f] of drop.files.entries()) {
      const file = path.join(temp, String(i));
      const hash = createHash('sha256');
      const parts = filePartsOf(f.size);
      const out = await fs.promises.open(file, 'wx', 0o600);
      try {
        for (let part = 0; part < parts; part++) {
          const c = await calls.chunk(id, i, part);
          let bytes: Uint8Array;
          try {
            bytes = await openSealedBytes(c.sealed, pcDeviceId, keys.openingKey, dropChunkContext({ ...at, file: i, part, parts, size: f.size }));
          } catch {
            throw new Refused('altered', i);
          }
          if (bytes.length !== filePartLength(f.size, part)) throw new Refused('altered', i);
          hash.update(bytes);
          await out.write(bytes);
        }
      } finally {
        await out.close();
      }
      if (hash.digest('hex') !== f.sha256) throw new Refused('wrong_hash', i);
      ready.push({ temp: file, name: f.name });
    }

    // Trust and the session may have changed while the chunks came down.
    const device = host.trust.get(drop.device_id);
    if (!device || device.revoked) throw new Refused('revoked_device');
    if (!host.canTell(session)) throw new Refused('session_closed');
    // Recorded before anything is written, so that the same send can never be applied twice.
    host.replay.add(drop.request_id, drop.expires_at + MAX_CLOCK_SKEW_SECONDS);
    const placed = await placeFiles(session.folder, ready, host.clock());
    const text = filesAddedText(
      placed.map((p, i) => ({ path: p, size: drop.files[i]!.size })),
      drop.note,
    );
    const held = host.tell(session, device.name, text);
    host.log.info('files_added', { request_id: id, device_id: drop.device_id, session_id: drop.session_id, files: placed.length });
    return { result: 'added', ...(held ? { held: true } : {}) };
  }
}
