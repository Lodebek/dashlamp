import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AdapterId, SessionSnapshot, SessionStatus, WaitSnapshot } from '@dashlamp/core';
import * as C from './core.js';
import { isPlainObject } from './fsutil.js';
import type { SessionRecord } from './stores.js';

/**
 * Sessions seen through Amberlight, the Windows taskbar app that watches every Claude Code session
 * and every AI chat tab in a browser. Its hook and its browser extension each keep one small JSON
 * status file per session in a status folder. This file reads those folders so the phone can list
 * a session even when DashLamp's own hook is not installed in that project.
 *
 * A "seen" session is shown and nothing more: no hook of ours holds it open, so it can never be
 * answered from the phone. Nothing here logs or uploads the text of a status file except through
 * the daemon's usual scrub and cap, and nothing here writes to the folders it reads.
 */

const DAY_MS = 24 * 3600 * 1000;
/** Where files stay readable if they are older than this: a session that has been silent for a day is gone. */
export const SEEN_MAX_AGE_MS = DAY_MS;
export const DEFAULT_SCAN_MS = 5000;
/** A status file larger than this is not one of Amberlight's. */
const MAX_FILE_BYTES = 256 * 1024;
/** The status text is cut to this before it is scrubbed, like every other raw text in the daemon. */
const RAW_TEXT_LIMIT = 200_000;

/**
 * The labels of the attention contract, spelled as the bar spells them. READY is IDLE for a session
 * that was never given a turn; the phone says "Ready" for it and groups it with Idle.
 */
export type AmberLabel = 'NEEDS YOU' | 'FAILED' | 'NEW' | 'WORKING' | 'READY' | 'IDLE';

/** One session (or browser tab) as one status file describes it. */
export interface SeenEntry {
  session_id: string;
  adapter: AdapterId;
  project_slug: string;
  title: string;
  status: SessionStatus;
  /** Amberlight's own label for it (see labelOf). */
  label: AmberLabel;
  /** The label is NEEDS YOU: the person is wanted, and the wait below says what for. */
  needs: boolean;
  /** Amberlight's name for the session (the `session` member), which is what its seen.txt is keyed by. */
  amberId: string;
  /** The status file's own `ts`, exactly as written: seen.txt matches it exactly, not rounded. */
  rawTs: number;
  /** State and flags as the file wrote them; the label is worked out from these and from seen.txt. */
  state: 'working' | 'needs' | 'ready' | 'done' | 'failed';
  asks: boolean;
  /** Whole seconds the finished turn ran (the status file's `ran`), or null. */
  ran: number | null;
  /** The status folder this file was read from; its parent holds seen.txt and marks\. */
  dir: string;
  /**
   * Amberlight's own record says this finish is unread: state done (not asking) or failed, with no exact
   * session and ts line in seen.txt. DashLamp's overlay of a request it just made is in readstate.ts.
   */
  amberUnread: boolean;
  /** The file itself says it has been looked at (browser tabs: the extension saw the reply). */
  fileSeen: boolean;
  /** The process that wrote it, if it said (Amberlight keeps an old file listed while that process lives). */
  pid: number;
  /** What the status file said it needs or asks. Raw; goes through the wait validator before it is uploaded. */
  waitText: string;
  /** When the current state began, in seconds. */
  since: number;
  /** When the file last said anything, in seconds. */
  updated_at: number;
  /** Claude Code only: where the conversation file should be. It may not exist (yet). */
  transcript_candidate?: string;
}

export interface SeenChange {
  session_id: string;
  adapter: AdapterId;
  /** Entered or left Needs you, Failed or New results (a finish, a read, an unread), or appeared or vanished in one of them. */
  attentionChanged: boolean;
}

/**
 * The status folders to read. DASHLAMP_AMBERLIGHT_DIRS (a path list) replaces the default pair;
 * set to an empty string it turns the feature off. The first default is where Amberlight keeps
 * them; the second is the name an interim install of it used.
 */
export function amberlightDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const override = env.DASHLAMP_AMBERLIGHT_DIRS;
  if (override !== undefined) return override.split(path.delimiter).map((d) => d.trim()).filter((d) => d !== '');
  const base = env.LOCALAPPDATA;
  if (!base || base.trim() === '') return [];
  return [path.join(base, 'Amberlight', 'status'), path.join(base, 'ClaudeSessions', 'status')];
}

/** A UUID-shaped id from a text, always the same for the same text. */
export function stableUuid(text: string): string {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Amberlight writes milliseconds; a value that small is taken as seconds. */
function toSeconds(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  return Math.floor(v > 1e11 ? v / 1000 : v);
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** Claude Code names a project's folder after its path with every character that is not a letter or digit replaced by "-". */
export function claudeProjectSlug(projectDir: string): string {
  return projectDir.replace(/[^A-Za-z0-9]/g, '-');
}

/**
 * Turns one status file into a session, or null when it is not one: no usable state, a Claude Code
 * file whose session is not a UUID, or a name that is not a status file.
 */
export function parseStatusFile(
  name: string,
  raw: unknown,
  mtimeMs: number,
  claudeHome: string,
  seenAt: ReadonlyMap<string, number> = NO_SEEN,
  dir = '',
): SeenEntry | null {
  if (!isPlainObject(raw)) return null;
  const state = str(raw.state);
  if (state !== 'working' && state !== 'needs' && state !== 'ready' && state !== 'done' && state !== 'failed') return null;
  const rawTs = typeof raw.ts === 'number' && Number.isFinite(raw.ts) ? raw.ts : 0;
  const updated = toSeconds(raw.ts) ?? Math.floor(mtimeMs / 1000);
  const since = toSeconds(raw.since) ?? updated;
  const browser = str(raw.entry) === 'browser' || name.startsWith('browser-');
  const text = (str(raw.question) || str(raw.detail)).slice(0, RAW_TEXT_LIMIT);
  const base = {
    state: state as SeenEntry['state'],
    asks: raw.asks === true,
    fileSeen: raw.seen === true,
    amberId: str(raw.session),
    rawTs,
    pid: typeof raw.pid === 'number' && Number.isFinite(raw.pid) ? raw.pid : 0,
    ran: typeof raw.ran === 'number' && Number.isFinite(raw.ran) && raw.ran >= 0 ? Math.floor(raw.ran) : null,
    dir,
    text,
    since,
    updated_at: updated,
  };
  const clip = (s: string): string => C.clean(s, C.CAPS.title).text.trim();
  if (browser) {
    const site = str(raw.project).trim();
    const siteSlug = /[A-Za-z0-9]/.test(site) ? C.slug(site) : 'browser';
    return labelled(
      {
        ...base,
        session_id: stableUuid(`amberlight-browser|${name}`),
        adapter: 'browser',
        project_slug: siteSlug,
        title: clip(str(raw.task)) || clip(str(raw.tabTitle)) || clip(site) || 'Browser tab',
      },
      seenAt,
    );
  }
  const id = str(raw.session);
  if (!C.isUuid(id)) return null;
  const projectDir = str(raw.projectDir);
  return labelled(
    {
      ...base,
      session_id: id,
      adapter: 'claude-code',
      project_slug: projectDir !== '' ? C.slug(projectDir) : C.slug(str(raw.project)),
      title: clip(str(raw.task)) || clip(str(raw.project)) || 'Claude Code session',
      ...(projectDir !== ''
        ? { transcript_candidate: path.join(claudeHome, '.claude', 'projects', claudeProjectSlug(projectDir), `${id}.jsonl`) }
        : {}),
    },
    seenAt,
  );
}

const NO_SEEN: ReadonlyMap<string, number> = new Map();

type Unlabelled = Omit<SeenEntry, 'label' | 'needs' | 'status' | 'waitText' | 'amberUnread'> & { text: string };

/**
 * The attention contract's rule for a session's state (notes/ATTENTION-CONTRACT.md sections 1 and 2):
 *  - Needs you: state needs, or a finished turn that ends in a question. It is not "unread" and no mark
 *    clears it; only an answer or the session moving on does.
 *  - A finished (done) or failed turn is unread until seen.txt holds the session with the very `ts` of
 *    its file (or the file itself says seen, as browser tabs do): then it is read.
 *  - done and unread: NEW; done and read: IDLE; failed and unread: FAILED; failed and read: IDLE.
 *  - working: WORKING; anything else: READY.
 */
export function labelOf(e: Pick<SeenEntry, 'state' | 'asks' | 'fileSeen' | 'amberId' | 'rawTs'>, seenAt: ReadonlyMap<string, number>): AmberLabel {
  if (e.state === 'needs' || (e.state === 'done' && e.asks)) return 'NEEDS YOU';
  if (e.state === 'done' || e.state === 'failed') {
    const read = e.fileSeen || (e.rawTs > 0 && seenAt.get(e.amberId) === e.rawTs);
    return read ? 'IDLE' : e.state === 'failed' ? 'FAILED' : 'NEW';
  }
  return e.state === 'working' ? 'WORKING' : 'READY';
}

/** What is uploaded for each label: NEEDS YOU is NEEDS_YOU (with a wait, see seenWait); WORKING is WORKING; the rest are IDLE and say more in the attention fields. */
function statusOf(label: AmberLabel): SessionStatus {
  return label === 'NEEDS YOU' ? 'NEEDS_YOU' : label === 'WORKING' ? 'WORKING' : 'IDLE';
}

function labelled(u: Unlabelled, seenAt: ReadonlyMap<string, number>): SeenEntry {
  const label = labelOf(u, seenAt);
  const { text, ...rest } = u;
  return { ...rest, label, needs: label === 'NEEDS YOU', amberUnread: label === 'NEW' || label === 'FAILED', status: statusOf(label), waitText: text };
}

/** The same entry under a newer seen.txt. */
export function relabel(e: SeenEntry, seenAt: ReadonlyMap<string, number>): SeenEntry {
  const label = labelOf(e, seenAt);
  if (label === e.label) return e;
  return { ...e, label, needs: label === 'NEEDS YOU', amberUnread: label === 'NEW' || label === 'FAILED', status: statusOf(label) };
}

/** Does this entry get a wait on the phone: only NEEDS YOU does (and it is a stop wait that can only be answered at the desk). */
export function hasWait(e: SeenEntry): boolean {
  return e.label === 'NEEDS YOU';
}

/** When the turn finished, as the finish the phone and the marks name; null while the session is not in a finished state. */
export function finishedAtOf(e: Pick<SeenEntry, 'state' | 'since'>): number | null {
  return e.state === 'done' || e.state === 'failed' ? e.since : null;
}

/** The snapshot of a seen session as it is uploaded, or null if core's validator refuses it. */
export function seenSnapshot(e: SeenEntry, unread: boolean = e.amberUnread): SessionSnapshot | null {
  const finished = finishedAtOf(e);
  return C.cleanSession({
    session_id: e.session_id,
    adapter: e.adapter,
    project_slug: e.project_slug,
    title: e.title,
    status: e.status,
    last_event_seq: 0,
    updated_at: e.updated_at,
    // Always sent, so the cloud knows this PC reports read state (null: read, or not a finish).
    unread_since: unread && finished !== null ? finished : null,
    ...(finished !== null ? { finished_at: finished } : {}),
    ...(e.state === 'failed' ? { failed: true } : {}),
    ...(e.ran !== null && finished !== null ? { ran_seconds: e.ran } : {}),
    ...(e.label === 'READY' ? { ready: true } : {}),
  });
}

/**
 * The wait of a NEEDS YOU or YOUR TURN seen session (the label tells which: see labelOf). It is never
 * answerable (nothing of ours holds a hook open for it), so the phone says it has to be answered
 * at the desk. Always a "stop" wait: a question wait needs the choices, which a status file does
 * not have. The id comes from the session and the moment the state began, so it stays the same
 * from sync to sync for as long as the session is in that state.
 */
export function seenWait(e: SeenEntry): WaitSnapshot | null {
  if (!hasWait(e)) return null;
  return C.cleanWait({
    wait_event_id: stableUuid(`amberlight-wait|${e.session_id}|${e.since}`),
    session_id: e.session_id,
    kind: 'stop',
    answerable: false,
    assistant_excerpt: e.waitText,
    detail: {},
    redactions: [],
    incomplete: false,
    opened_at: e.since,
  });
}

/** A record shaped like the daemon's own, for code that answers conversation requests from a session. */
export function seenRecord(e: SeenEntry, transcriptPath: string | undefined): SessionRecord {
  return {
    key: `seen:${e.session_id}`,
    session_id: e.session_id,
    adapter: e.adapter,
    project_slug: e.project_slug,
    title: e.title,
    title_source: 'tool',
    status: e.status,
    ...(transcriptPath ? { transcript_path: transcriptPath } : {}),
    last_event_seq: 0,
    shown_rule_ids: [],
    updated_at: e.updated_at,
  };
}

interface Cached {
  size: number;
  mtimeMs: number;
  entry: SeenEntry | null;
}

export interface WatcherOptions {
  dirs: string[];
  clock: () => number;
  scanMs: number;
  /** The folder that holds `.claude`; the user's home folder. */
  claudeHome: string;
  onChange: (changes: SeenChange[]) => void;
  onError?: (e: unknown) => void;
}

/** Lists the status folders every few seconds and keeps what they say. Never throws into its owner. */
export class AmberlightWatcher {
  private timer: NodeJS.Timeout | null = null;
  private readonly cache = new Map<string, Cached>();
  private current = new Map<string, SeenEntry>();
  private folderFound = false;
  private seenAt: ReadonlyMap<string, number> = NO_SEEN;

  constructor(private readonly o: WatcherOptions) {}

  start(): void {
    if (this.timer) return;
    this.scan();
    this.timer = setInterval(() => this.scan(), this.o.scanMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** At least one of the status folders exists. */
  get found(): boolean {
    return this.folderFound;
  }

  /** What the folders say now. */
  entries(): SeenEntry[] {
    return [...this.current.values()];
  }

  /** The conversation file for a seen Claude Code session, if it exists right now. */
  transcriptOf(e: SeenEntry): string | undefined {
    const p = e.transcript_candidate;
    if (!p) return undefined;
    try {
      return fs.statSync(p).isFile() ? p : undefined;
    } catch {
      return undefined;
    }
  }

  /** One look at the folders. Called by the timer; tests call it directly. */
  scan(): void {
    try {
      this.scanFolders();
    } catch (e) {
      this.o.onError?.(e);
    }
  }

  private scanFolders(): void {
    const next = new Map<string, SeenEntry>();
    const livePaths = new Set<string>();
    let found = false;
    const now = this.o.clock();
    // Which finished sessions the person has looked at: Amberlight keeps them in seen.txt, next to its status folder.
    const seenAt = readSeenFiles(this.o.dirs);
    this.seenAt = seenAt;
    for (const dir of this.o.dirs) {
      let names: string[];
      try {
        names = fs.readdirSync(dir);
        found = true;
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.toLowerCase().endsWith('.json')) continue;
        const file = path.join(dir, name);
        let st: fs.Stats;
        try {
          st = fs.statSync(file);
        } catch {
          continue;
        }
        if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
        // Past a day, Amberlight keeps listing a file only while the process that wrote it is alive.
        const stale = now - st.mtimeMs > SEEN_MAX_AGE_MS;
        livePaths.add(file);
        let hit = this.cache.get(file);
        if (!hit || hit.size !== st.size || hit.mtimeMs !== st.mtimeMs) {
          let entry: SeenEntry | null = null;
          let readable = true;
          try {
            entry = parseStatusFile(name, JSON.parse(fs.readFileSync(file, 'utf8')) as unknown, st.mtimeMs, this.o.claudeHome, NO_SEEN, dir);
          } catch {
            readable = false; // half written, or not JSON: look again next round
          }
          if (!readable) {
            this.cache.delete(file);
            continue;
          }
          hit = { size: st.size, mtimeMs: st.mtimeMs, entry };
          this.cache.set(file, hit);
        }
        // The same session in two folders: the newer word wins.
        if (stale && !(hit.entry && processAlive(hit.entry.pid))) continue;
        const e = hit.entry ? relabel(hit.entry, seenAt) : null;
        if (!e) continue;
        const have = next.get(e.session_id);
        if (!have || e.updated_at >= have.updated_at) next.set(e.session_id, e);
      }
    }
    for (const f of [...this.cache.keys()]) if (!livePaths.has(f)) this.cache.delete(f);
    this.folderFound = found;
    const changes = diff(this.current, next);
    this.current = next;
    if (changes.length > 0) this.o.onChange(changes);
  }
}

/** seen.txt of each status folder's parent: lines of `<session> <ts>`, as Amberlight writes them. */
export function readSeenFiles(dirs: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const dir of dirs) {
    try {
      const text = fs.readFileSync(path.join(path.dirname(dir), 'seen.txt'), 'utf8');
      for (const line of text.split(/\r?\n/)) {
        const p = line.split(' ');
        const ts = Number(p[1]);
        if (p.length === 2 && p[0] !== '' && Number.isFinite(ts)) out.set(p[0]!, ts);
      }
    } catch {
      // no seen.txt (yet): nothing has been looked at
    }
  }
  return out;
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sameEntry(a: SeenEntry, b: SeenEntry): boolean {
  return (
    a.status === b.status &&
    a.title === b.title &&
    a.project_slug === b.project_slug &&
    a.label === b.label &&
    a.needs === b.needs &&
    a.ran === b.ran &&
    a.waitText === b.waitText &&
    a.since === b.since &&
    a.updated_at === b.updated_at
  );
}

/** Which of the three states that call for the person (or a quiet look) an entry is in; '' for any other. */
function attentionKey(e: SeenEntry): string {
  return e.label === 'NEEDS YOU' || e.label === 'FAILED' || e.label === 'NEW' ? e.label : '';
}

function diff(before: Map<string, SeenEntry>, after: Map<string, SeenEntry>): SeenChange[] {
  const out: SeenChange[] = [];
  for (const [id, e] of after) {
    const old = before.get(id);
    if (!old) out.push({ session_id: id, adapter: e.adapter, attentionChanged: attentionKey(e) !== '' });
    else if (!sameEntry(old, e)) out.push({ session_id: id, adapter: e.adapter, attentionChanged: attentionKey(old) !== attentionKey(e) || (attentionKey(e) !== '' && old.since !== e.since) });
  }
  for (const [id, old] of before) if (!after.has(id)) out.push({ session_id: id, adapter: old.adapter, attentionChanged: attentionKey(old) !== '' });
  return out;
}

/** The user's home folder, where `.claude` lives. */
export function defaultClaudeHome(): string {
  return os.homedir();
}
