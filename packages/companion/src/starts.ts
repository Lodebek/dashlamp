/**
 * Starting a session asked for by one of the person's devices.
 *
 * Everything is decided here, on the PC: the signature against keys trusted on this PC, the same
 * replay cache replies use, a folder offered at this PC that is still the folder that was offered,
 * and the limits. The server only carries the request and the answer.
 */
import fs from 'node:fs';
import os from 'node:os';
import type { PhoneDevicePublic, StartAck, StartRefusal } from '@dashlamp/core';
import * as C from './core.js';
import { unlockRefusal } from './locks.js';
import { pickReaders } from './conversation.js';
import { folderUnchanged, loadFolders, type FolderRules } from './folders.js';
import { isPlainObject, readJsonFile, writeJsonAtomic } from './fsutil.js';
import type { EndResult, SessionLauncher, Notifier } from './launcher.js';
import { errorCode, type Logger } from './log.js';
import { statePath } from './paths.js';
import type { ReplayCache, SessionRecord, TrustStore } from './stores.js';

const HOUR = 3600;
const KEEP_SECONDS = 7 * 24 * HOUR;
const MAX_PER_SYNC = 10;

interface Launched {
  at: number;
  session_key: string;
  pid: number | null;
  /** When that process started; with the pid, the only thing that may be ended. */
  started?: string | null;
}

interface StartState {
  /** What was answered for each request id, so that one handed out twice gets the same answer and starts nothing. */
  outcomes: Record<string, { ack: StartAck; at: number }>;
  launches: Launched[];
}

export interface StartsHost {
  home: string;
  launcher: SessionLauncher | null;
  notify: Notifier | null;
  trust: TrustStore;
  replay: ReplayCache;
  log: Logger;
  now: () => number;
  /** This PC's id and name. Null when not paired. */
  pc(): { id: string; name: string } | null;
  session(key: string): SessionRecord | undefined;
  /** Lists the session that has just been opened. */
  addSession(record: SessionRecord): void;
  /** Keeps the answer until a sync has carried it. */
  queueAck(ack: StartAck): void;
  rules?: FolderRules;
  /** Opens words a device sealed to this PC (core start.ts, v2). */
  openText?: (sealed: C.Sealed, context: string) => Promise<string>;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class Starts {
  private state: StartState;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly host: StartsHost) {
    const r = readJsonFile(statePath(host.home, 'starts'));
    const v = r.status === 'ok' && isPlainObject(r.value) ? r.value : {};
    this.state = {
      outcomes: isPlainObject(v.outcomes) ? (v.outcomes as StartState['outcomes']) : {},
      // A damaged file must not reset the limits to nothing.
      launches: Array.isArray(v.launches)
        ? (v.launches as Launched[]).filter((l) => isPlainObject(l) && typeof l.at === 'number')
        : r.status === 'corrupt'
          ? Array.from({ length: C.MAX_STARTS_PER_HOUR }, () => ({ at: host.now(), session_key: '', pid: null }))
          : [],
    };
  }

  private save(): void {
    const now = this.host.now();
    for (const [id, o] of Object.entries(this.state.outcomes)) if (now - o.at > KEEP_SECONDS) delete this.state.outcomes[id];
    this.state.launches = this.state.launches.filter((l) => now - l.at < KEEP_SECONDS);
    writeJsonAtomic(statePath(this.host.home, 'starts'), { v: 1, ...this.state });
  }

  /** Handles what a sync handed over, one at a time and in order. Resolves when all are answered. */
  handle(requests: readonly unknown[]): Promise<void> {
    for (const signed of requests.slice(0, MAX_PER_SYNC)) {
      const run = async (): Promise<void> => {
        try {
          await this.one(signed);
        } catch (e) {
          this.host.log.error('start_failed', { code: errorCode(e) });
        }
      };
      this.chain = this.chain.then(run, run);
    }
    return this.chain;
  }

  private alive(pid: number): boolean {
    const launcher = this.host.launcher;
    return launcher?.alive ? launcher.alive(pid) : pidAlive(pid);
  }

  /** The launch this PC made for a session, when it can still be ended from a device. */
  private ending(sessionKey: string): (Launched & { pid: number; started: string }) | null {
    const l = this.state.launches.find((x) => x.session_key === sessionKey);
    if (!this.host.launcher?.end || !l || l.pid === null || !l.started || !this.alive(l.pid)) return null;
    return l as Launched & { pid: number; started: string };
  }

  canEnd(sessionKey: string): boolean {
    return this.ending(sessionKey) !== null;
  }

  /** Ends only what this PC launched for this session; the launcher checks the start time again. */
  async end(sessionKey: string): Promise<EndResult> {
    const l = this.ending(sessionKey);
    if (!l) return 'not_ours';
    const result = await this.host.launcher!.end!(l.pid, l.started);
    if (result === 'ended') {
      const launched: Launched = l;
      launched.pid = null;
      launched.started = null;
      this.save();
    }
    return result;
  }

  /** Sessions started from a device that are still open. */
  openCount(): number {
    const now = this.host.now();
    return this.state.launches.filter((l) => {
      const s = this.host.session(l.session_key);
      if (s?.status === 'DONE') return false;
      if (l.pid !== null) return now - l.at < KEEP_SECONDS && this.alive(l.pid);
      return now - l.at < 24 * HOUR;
    }).length;
  }

  /** Sessions whose program ended before it ever reported (no hooks, or it could not run) are finished. */
  endedSilently(): string[] {
    return this.state.launches
      .filter((l) => l.pid !== null && this.host.session(l.session_key)?.device_start?.heard === false && !this.alive(l.pid))
      .map((l) => l.session_key);
  }

  private async one(signed: unknown): Promise<void> {
    const { host } = this;
    const start = isPlainObject(signed) && isPlainObject(signed.start) ? signed.start : null;
    const requestId = start && C.isUuid(start.request_id) ? start.request_id : null;
    const pc = host.pc();
    if (!requestId || !pc) {
      host.log.warn('start_unreadable');
      return;
    }
    const known = this.state.outcomes[requestId];
    if (known) {
      host.queueAck(known.ack);
      return;
    }
    const folders = loadFolders(host.home);
    const checked = await C.verifyStart(signed, {
      pcDeviceId: pc.id,
      now: host.now(),
      trustedDevices: (id) => {
        const d = host.trust.get(id);
        return d ? { jwk: d.jwk, revoked: d.revoked === true } : undefined;
      },
      hasSeenRequestId: (id) => host.replay.has(id),
      hasFolder: (id) => folders.some((f) => f.id === id),
      ...(host.openText ? { openText: host.openText } : {}),
    });
    // Refusals that do not prove who asked are answered but not remembered: they must not be able
    // to take the place of the answer to a real request with the same id.
    if (!checked.ok) return this.refuse(requestId, checked.reason, false);
    const s = checked.start;
    // A replay cache that cannot be read cannot say what has been seen.
    if (host.replay.corrupt) return this.refuse(requestId, 'replayed', false);
    // Recorded before anything else is done, so that the same words can never start twice.
    host.replay.add(s.request_id, s.expires_at + C.MAX_CLOCK_SKEW_SECONDS);
    if (await unlockRefusal(host.trust, s.device_id, isPlainObject(signed) ? signed.proof : undefined, host.now())) return this.refuse(s.request_id, 'not_unlocked');

    if (!host.launcher) return this.refuse(s.request_id, 'not_set_up');
    const unavailable = host.launcher.unavailable();
    if (unavailable) return this.refuse(s.request_id, unavailable);
    const folder = folders.find((f) => f.id === s.folder_id)!;
    if (!folderUnchanged(folder, host.rules)) return this.refuse(s.request_id, 'folder_changed');
    const now = host.now();
    if (this.state.launches.filter((l) => now - l.at < HOUR).length >= C.MAX_STARTS_PER_HOUR) return this.refuse(s.request_id, 'hourly_limit');
    if (this.openCount() >= C.MAX_OPEN_STARTED) return this.refuse(s.request_id, 'open_limit');

    const device = C.plainName(host.trust.get(s.device_id)!.name, 'paired device');
    const title = `${C.PRODUCT_NAME}: started from ${device}`;
    const toolSessionId = C.newId();
    const key = `claude-code:${toolSessionId}`;
    // Listed before it is opened, so the session's first report finds it and is not taken for work at the desk.
    const words = C.sanitizeText(s.text).trim();
    const record: SessionRecord = {
      key,
      session_id: C.newId(),
      adapter: 'claude-code',
      project_slug: C.slug(folder.path),
      title: C.clean(words.split(/\r?\n/)[0] ?? '', C.CAPS.title).text,
      title_source: 'prompt',
      status: 'WORKING',
      current_task: C.clean(words, C.CAPS.currentTask).text,
      last_event_seq: 0,
      shown_rule_ids: [],
      updated_at: now,
      prompted: true,
      turn_started_at: now,
      folder: folder.path,
      device_start: { heard: false, first_prompt_due: true },
    };
    // Counted before the launch: a launch that fails half way still counts.
    const launched: Launched = { at: now, session_key: key, pid: null };
    this.state.launches.push(launched);
    this.save();
    host.addSession(record);
    try {
      const r = await host.launcher.launch({
        sessionId: toolSessionId,
        folder: folder.path,
        text: C.startTextForAgent(device, pc.name, s.text),
        title,
      });
      launched.pid = r.pid;
      launched.started = r.started ?? null;
    } catch (e) {
      host.log.warn('start_launch_failed', { request_id: s.request_id, code: errorCode(e) });
      record.status = 'DONE';
      this.state.launches.splice(this.state.launches.indexOf(launched), 1);
      return this.refuse(s.request_id, 'launch_failed');
    }
    host.log.info('session_started', { request_id: s.request_id, device_id: s.device_id, session_id: record.session_id });
    this.answer({ request_id: s.request_id, result: 'started', session_id: record.session_id }, true);
    host.notify?.(title, `A session was started from ${device}. Its window is minimized on this computer.`);
  }

  private refuse(requestId: string, reason: StartRefusal, remember = true): void {
    this.host.log.warn('start_refused', { request_id: requestId, reason });
    this.answer({ request_id: requestId, result: 'refused', reason }, remember);
  }

  private answer(ack: StartAck, remember: boolean): void {
    if (remember) this.state.outcomes[ack.request_id] = { ack, at: this.host.now() };
    this.save();
    this.host.queueAck(ack);
  }
}

// ---------------------------------------------------------------------------
// The offered folders, sealed for the trusted devices.
// ---------------------------------------------------------------------------

export function pcName(stored: string | undefined): string {
  return stored && stored.trim() !== '' ? stored : os.hostname();
}

export interface FolderPublication {
  /** Changes when the folders or the devices that may read them change. '' when there is nothing to show. */
  fingerprint: string;
  /** null: take the list down. */
  seal(): Promise<C.Sealed | null>;
}

/**
 * What the server should hold for this PC's folders: ids and folder names sealed for the trusted
 * devices, so the server can read neither. Paths never leave the PC.
 */
export async function folderPublication(home: string, phones: readonly PhoneDevicePublic[], trust: TrustStore, pcDeviceId: string): Promise<FolderPublication> {
  const folders = loadFolders(home);
  const readers = folders.length > 0 ? await pickReaders(phones, trust) : [];
  if (readers.length === 0) return { fingerprint: '', seal: async () => null };
  const list: C.FolderList = { v: 1, folders: folders.map((f) => ({ id: f.id, label: f.label })) };
  return {
    fingerprint: JSON.stringify([pcDeviceId, list.folders, readers.map((r) => [r.device_id, r.reading_key_jwk.x])]),
    seal: () => C.sealFor(readers, JSON.stringify(list), C.folderListContext({ pc_device_id: pcDeviceId })),
  };
}

/** For `dashlamp setup`: folders where Claude Code sessions have already run on this PC, newest first. */
export async function seenFolders(cachedFolders: readonly string[], claudeHome: string, limit = 12): Promise<string[]> {
  const out = new Map<string, string>();
  const add = (f: string): void => {
    const k = process.platform === 'win32' ? f.toLowerCase() : f;
    if (out.size < limit && !out.has(k)) out.set(k, f);
  };
  cachedFolders.forEach(add);
  const projects = `${claudeHome}/projects`;
  try {
    const dirs = await fs.promises.readdir(projects);
    const newest: { file: string; at: number }[] = [];
    for (const d of dirs.slice(0, 500)) {
      try {
        let best: { file: string; at: number } | null = null;
        for (const f of await fs.promises.readdir(`${projects}/${d}`)) {
          if (!f.endsWith('.jsonl')) continue;
          const at = (await fs.promises.stat(`${projects}/${d}/${f}`)).mtimeMs;
          if (!best || at > best.at) best = { file: `${projects}/${d}/${f}`, at };
        }
        if (best) newest.push(best);
      } catch {
        /* not a folder of conversations */
      }
    }
    newest.sort((a, b) => b.at - a.at);
    for (const n of newest.slice(0, 40)) {
      if (out.size >= limit) break;
      // Only the working folder is read, from the start of the file.
      const h = await fs.promises.open(n.file, 'r');
      try {
        const buf = Buffer.alloc(64 * 1024);
        const { bytesRead } = await h.read(buf, 0, buf.length, 0);
        const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(buf.toString('utf8', 0, bytesRead));
        if (m) add(JSON.parse(m[1]!) as string);
      } finally {
        await h.close();
      }
    }
  } catch {
    /* no conversations on this PC */
  }
  return [...out.values()];
}
