import fs from 'node:fs';
import net from 'node:net';
import type {
  CompanionCommand,
  DecisionEvent,
  HookRequest,
  HookResult,
  PcSyncRequest,
  PhoneDevicePublic,
  QuestionSpec,
  ReadMark,
  ReadingKeyPublic,
  ReplyAck,
  ReplyEnvelope,
  ReplyRejection,
  SessionSnapshot,
  SessionStatus,
  StandingRule,
  WaitKind,
  WaitSnapshot,
} from '@dashlamp/core';
import {
  AmberlightWatcher,
  amberlightDirs,
  defaultClaudeHome,
  DEFAULT_SCAN_MS,
  hasWait,
  seenRecord,
  seenSnapshot,
  seenWait,
  stableUuid,
  type SeenChange,
  type SeenEntry,
} from './amberlight.js';
import { ChangeWatcher } from './change-watcher.js';
import { ReadState } from './readstate.js';
import { PollingReplyChannel, type ReplyChannel } from './channel.js';
import { CloudClient, CloudError, MAX_LOOKING_SECONDS, type FetchLike, type RawStartsResponse, type RawSyncResponse } from './cloud.js';
import { loadConfig, saveConfig, type CompanionConfig } from './config.js';
import type { CodeWindow, PhoneConfirm, PhoneConfirmAnswer } from './confirm.js';
import { parseLockNotice, riskyTool } from '@dashlamp/core';
import { unlockRefusal } from './locks.js';
import * as C from './core.js';
import { antigravitySummary, antigravityTranscript } from './antigravity-transcript.js';
import { answerRequest, readRequest } from './conversation.js';
import { addTurn, findMadeFiles, writtenPaths } from './made-files.js';
import { openSealed } from '@dashlamp/core';
import { Asks } from './asks.js';
import { Drops } from './drops.js';
import { loadPcKeys, type PcKeys } from './pckeys.js';
import { readFileRequest, sendFile, sendMadeList, type ShareInput } from './made-share.js';
import { isPlainObject } from './fsutil.js';
import { errorCode, Logger } from './log.js';
import {
  canInjectContext,
  folderName,
  hookFacts,
  parseHookRequest,
  permissionExcerpt,
  permissionSummary,
  questionsExcerpt,
  type HookFacts,
  typedPart,
} from './normalize.js';
import { statePath } from './paths.js';
import type { EndResult, Notifier, SessionLauncher } from './launcher.js';
import { loadFolders } from './folders.js';
import { folderPublication, pcName, Starts } from './starts.js';
import { ListenerFiles, slotWaitId, type Registration } from './listeners.js';
import { CONVERSATION_ID_RE, SidecarFiles, isAppTranscript, sidecarSlot } from './antigravity-sidecar.js';
import { hookedNoReply, LISTENER_START_SECONDS, seenNoReply } from './no-reply.js';
import { NO_PRESENCE, type PresenceProbe } from './presence.js';
import {
  loadCache,
  loadCredentials,
  minimalJwk,
  ReplayCache,
  saveCache,
  TrustStore,
  type CacheData,
  type Credentials,
  type SessionRecord,
} from './stores.js';

/** Put in front of a denial that carries a note from the user. */
export const DENIED_LEAD = 'The user denied this action. Do not retry it or work around it.';

const PASS: HookResult = { t: 'result', action: 'pass' };
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const REQUEST_READ_TIMEOUT_MS = 10_000;
const MAX_REPLIES_PER_BATCH = 50;
const MAX_EVENTS = 1000;
/** The server sends at most 500 events per sync (MAX_SYNC_EVENTS); anything past that is ignored. */
const MAX_EVENTS_PER_SYNC = 500;
const MAX_RULES = 200;
const MAX_PHONES = 50;
/** Devices this PC will put a "Is this device yours?" box up for in one run of the companion. */
const MAX_PHONE_QUESTIONS = 5;
/** How often a paired PC with no trusted phone yet asks the server for the list of phones. */
const SETUP_SYNC_SECONDS = 10;

// Watching the change counter (change-watcher.ts). Each look is one small request to the web
// app's cache; none of them reaches the database. The hosted plan counts requests too, so the
// pace follows how likely an answer is.
/** Something can be answered and there was activity lately: as fast as the reply poll used to be (config poll_interval_seconds). */
const WATCH_FAST_FOR_MS = 10 * 60_000;
/** Something can be answered, but it has been quiet for a while. */
const WATCH_STEADY_MS = 10_000;
/**
 * Nothing can be answered: a new phone, a rule, a page asking "is this PC there?", or a person who
 * has just opened a page and wants to read a conversation. This is also how long a person who has
 * just opened a page can wait before the PC hears of it. It was 30 seconds, and a conversation took
 * up to 44 (seen December 20). At 10 seconds a PC left running all month makes about 259,000 small
 * requests to the web app's cache, a quarter of the plan's million, none of which reach the database.
 */
const WATCH_IDLE_MS = 10_000;
/** A person is looking at a page of this account (the server says so in each sync): look this often until they stop. */
const WATCH_LOOKING_MS = 1_000;
/** While a person is looking, a failed call is tried again at once, then every second, before any longer back-off. */
const QUICK_RETRY_MS = [0, 1_000, 1_000, 1_000];
/** No phone is trusted yet: the "Is this device yours?" box should follow pairing by seconds, for the first half hour. */
const WATCH_SETUP_MS = 5_000;
const WATCH_SETUP_FOR_MS = 30 * 60_000;
/**
 * A real sync is still made this often while the counter is trusted, in case the cached copy is
 * wrong in a way that cannot be seen from here. Each one wakes the hosted database for about six
 * minutes, which is why it is hours and not the two minutes of the heartbeat.
 */
const SAFETY_SYNC_WAITING_S = 2 * 3600;
const SAFETY_SYNC_IDLE_S = 6 * 3600;
/** After the counter is found broken, the old polling is used for this long before it is tried again. */
const WATCH_RETRY_MS = 30 * 60_000;
/** How long after an unanswered "Is this device yours?" box the PC may show it again. */
const PHONE_QUESTION_RETRY_MS = 5 * 60_000;
/**
 * Raw text is cut to this before it is scrubbed. Every upload cap is far below it, so whatever a
 * cut here could leave of a secret is always removed by the cap that follows the scrub.
 */
const RAW_TEXT_LIMIT = 200_000;
const DONE_VISIBLE_SECONDS = 3600;
/** The server's limits on one sync (MAX_SYNC_SESSIONS and MAX_SYNC_WAITS in the server's pc.ts routes). */
const MAX_SYNC_SESSIONS = 100;
const MAX_SYNC_WAITS = 100;
/** After a restart a session that needed the person is still listed as needing them, for this long since it last did anything. */
const REMEMBERED_NEED_SECONDS = 24 * 3600;

/** A seen session entering or leaving the needs-you state is synced within about this long. */
const SEEN_PROMPT_MS = 1000;
/** Any other change among seen sessions (working or idle, a new title) waits this long, so it costs at most one sync a minute. */
const SEEN_BATCH_MS = 60_000;
const SESSION_FORGET_SECONDS = 7 * 24 * 3600;

export interface DaemonOptions {
  home: string;
  pipe: string;
  fetch?: FetchLike;
  /** Milliseconds since the epoch. Injectable for tests. */
  clock?: () => number;
  /** How often away state, listening and heartbeats are re-evaluated. */
  tickMs?: number;
  /** Delay that gathers several changes into one sync. */
  syncDebounceMs?: number;
  echoLog?: boolean;
  /** Replace the reply channel (a push-based one, or a test double). */
  channelFactory?: (d: Daemon) => ReplyChannel;
  /** Reads idle time and the window in front (presence.ts). Default: cannot tell. */
  presence?: PresenceProbe;
  /** Opens sessions asked for by a device (launcher.ts). Default: none, so such a request is refused. */
  launcher?: SessionLauncher | null;
  /** Shows a notification on this PC. Default: none. */
  notify?: Notifier | null;
  /** Asks on this PC's screen whether a newly added device is the person's own (confirm.ts). Default: never asks. */
  confirmPhone?: PhoneConfirm | null;
  /** Puts this PC's code on its screen when a trusted device asks (confirm.ts). Default: none. */
  showCode?: CodeWindow | null;
  /** Timings for watching the change counter, in milliseconds. For tests; the defaults are at the top of this file. */
  watch?: { steadyMs?: number; idleMs?: number; setupMs?: number; lookingMs?: number; staleAfterMs?: number; retryMs?: number };
  /**
   * Reading Amberlight's status files (amberlight.ts). For tests: which folders (default: the real
   * ones, or DASHLAMP_AMBERLIGHT_DIRS), how often to look, the two sync delays, and where `.claude` is.
   */
  amberlight?: { dirs?: string[]; scanMs?: number; promptMs?: number; batchMs?: number; claudeHome?: string };
}

interface Conn {
  readonly closed: boolean;
  onClose(cb: () => void): void;
}

interface Wait {
  wait_event_id: string;
  session_key: string;
  session_id: string;
  kind: WaitKind;
  /** A hook is holding this wait open, so a verified reply can still be delivered. */
  answerable: boolean;
  mode?: 'block' | 'rewake';
  /** excerpt, detail and incomplete are exactly what is uploaded; replies are checked against their digest. */
  excerpt: string;
  detail: WaitSnapshot['detail'];
  redactions: string[];
  /** Some text was cut or hidden before upload; the phone cannot allow a permission wait with this set. */
  incomplete: boolean;
  opened_at: number;
  /** question waits: the original questions, in the order shown on the phone. */
  originalQuestions?: QuestionSpec[];
  respond?: (r: HookResult) => void;
  timer?: NodeJS.Timeout;
  /** Set on a wait made from a standing listener's registration (see listeners.ts); there is no held hook. */
  listener?: { tool: string; slot: string };
}

/** A verified reply for a session that was working: held here until it stops (contract section 6). */
interface HeldReply {
  reply_id: string;
  session_key: string;
  text: string;
  at: number;
}

/** A delivery written to a listener's inbox, until the listener picks it up (or 30 s pass). */
interface Delivering {
  reply_id: string;
  session_key: string;
  tool: string;
  slot: string;
  deadline: number;
  /** Set when this delivery is that many "files were added" messages, not a reply. */
  notes?: number;
}

/** The most turns kept for a session whose conversation is built from hook calls. */
const MAX_HOOK_TURNS = 100;

/** How long a verified reply may wait for a working session to stop. */
const HELD_REPLY_SECONDS = 12 * 3600;
/** How long a written delivery may wait to be picked up before it is taken back and the phone told. */
const DELIVERY_SECONDS = 30;
/** A message the Antigravity sidecar is sending cannot be taken back; after this much longer it is given up on. */
const SENDING_GRACE_SECONDS = 90;

export interface SyncOutcome {
  ok: boolean;
  error?: string;
  replies?: number;
  /** The account's change counter as the database had it at this sync. */
  mark?: number | null;
}

export type CommandResponse = { t: 'cmd_result'; ok: true; [k: string]: unknown } | { t: 'cmd_result'; ok: false; message: string };

export { typedPart };

export class Daemon {
  readonly home: string;
  readonly pipe: string;
  config: CompanionConfig;
  readonly log: Logger;

  private readonly clock: () => number;
  private readonly tickMs: number;
  private readonly syncDebounceMs: number;
  private readonly cloud: CloudClient;
  private readonly trust: TrustStore;
  private readonly confirmPhone: PhoneConfirm | null;
  /** Devices a box was shown for in this run: how many times, when last, and whether the person answered. */
  private readonly askedPhones = new Map<string, { times: number; at: number; answered: boolean }>();
  private askingAboutPhone = false;
  private phonesMark: string | null = null;
  private readonly watcher: ChangeWatcher;
  /** For reading the cached change counter; learned from the server at each sync. */
  private markKey: string | null = null;
  /** The last cached counter read; sent with every request so the server can tell its cache is behind. */
  private seenMark: number | null = null;
  private watchOffUntil = 0;
  private watchBroken: string | null = null;
  private readonly startedAt: number;
  private readonly watchMs: { steady: number; idle: number; setup: number; looking: number; retry: number };
  /** Until when the server says a person is looking at a page (this PC's clock). Only changes the pace of looking at the counter. */
  private lookingUntil = 0;
  private readonly replay: ReplayCache;
  private readonly channel: ReplyChannel;
  private cache: CacheData;
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly asks: Asks;
  private readonly starts: Starts;
  private readonly drops: Drops;
  /** This PC's own keys, read or made once. */
  private pcKeys: Promise<PcKeys | null> | null = null;
  /** Reads Amberlight's status files; null when turned off (config or environment). */
  private readonly amberlight: AmberlightWatcher | null;
  /** Which finished sessions are unread, and what a phone's read and unread requests do (readstate.ts). */
  private readonly read: ReadState;
  /** Sessions that needed the person when this program started, and have not been heard from since. */
  private readonly restoredNeeds = new Set<string>();
  private readonly seenMs: { prompt: number; batch: number };
  private seenDirty = false;
  private seenPromptTimer: NodeJS.Timeout | null = null;
  private seenBatchTimer: NodeJS.Timeout | null = null;
  private seenCounts = '';
  private listenerGrace: NodeJS.Timeout | null = null;
  private readonly waits = new Map<string, Wait>();
  private readonly files: ListenerFiles;
  private readonly sidecar: SidecarFiles;
  /** The listener slots last seen live, to notice a change. */
  private armed = '';
  private readonly held = new Map<string, HeldReply>();
  private readonly delivering = new Map<string, Delivering>();
  private readonly presence: PresenceProbe;
  /** Session key to the name of its folder, for matching against the window in front. Memory only. */

  private server: net.Server | null = null;
  private readonly sockets = new Set<net.Socket>();
  private tickTimer: NodeJS.Timeout | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  /** Conversation requests already answered (session id + requested_at), oldest first; bounded. */
  private readonly answeredConversations = new Set<string>();
  /** Requests whose skip was already logged, so a request listed on every sync logs once. */
  private readonly reportedConversations = new Set<string>();
  private answeringConversations = false;
  /** Requests being answered now, and whether another arrived meanwhile. */
  private conversationBatch = new Set<string>();
  private conversationMissed = false;
  /** Looking for made files, one turn at a time. */
  private scanChain: Promise<unknown> = Promise.resolve();
  /** Sending lists and files, one at a time. */
  private shareChain: Promise<unknown> = Promise.resolve();
  /** File requests queued or being sent (session id + file id), so one listed on every sync is sent once. */
  private readonly sendingFiles = new Set<string>();
  private syncChain: Promise<unknown> = Promise.resolve();
  private replyChain: Promise<unknown> = Promise.resolve();
  private syncFailures = 0;
  private syncBackoffUntil = 0;
  private lastSyncAttemptAt = 0;
  private lastSyncError: string | null = null;
  /** A "back at the desk" sync that failed, retried with the same body. */
  private pendingDeskSync: PcSyncRequest | null = null;

  private manualAway = false;
  private lastDeskAt: number;
  private awayNow = false;
  /**
   * Sessions that a reply from the phone has just woken (background-wake stops), by session key,
   * with the time until which the wake is expected. In the VS Code panel a wake arrives as a
   * prompt event about 100 ms after the reply is handed over (seen December 19, 2026). That prompt
   * is the reply, not a person at the keyboard, so it must not count as being back at the desk:
   * if it did, the session's next question would stay on the PC and never reach the phone.
   */
  private readonly wakeExpected = new Map<string, number>();
  private static readonly WAKE_WINDOW_MS = 15_000;
  private listenActivityAt = 0;
  private lastPruneAt = 0;
  private stopped = false;

  constructor(opts: DaemonOptions) {
    this.home = opts.home;
    this.pipe = opts.pipe;
    this.clock = opts.clock ?? Date.now;
    this.tickMs = opts.tickMs ?? 1000;
    this.syncDebounceMs = opts.syncDebounceMs ?? 300;
    fs.mkdirSync(this.home, { recursive: true, mode: 0o700 });
    this.log = new Logger(statePath(this.home, 'log'), opts.echoLog ?? false);
    const { config, corrupt } = loadConfig(this.home);
    this.config = config;
    if (corrupt) this.log.warn('config_corrupt_using_defaults');
    this.trust = new TrustStore(this.home);
    this.confirmPhone = opts.confirmPhone ?? null;
    if (this.trust.corrupt) this.log.error('trusted_phones_corrupt_trusting_nobody');
    this.files = new ListenerFiles(this.home, () => this.clock());
    this.sidecar = new SidecarFiles(this.home, () => this.clock());
    this.replay = new ReplayCache(this.home);
    if (this.replay.corrupt) this.log.error('replay_cache_corrupt');
    this.drops = new Drops({
      home: this.home,
      trust: this.trust,
      replay: this.replay,
      log: this.log,
      clock: this.clock,
      keys: () => this.keys(),
      session: (id) => [...this.sessions.values()].find((s) => s.session_id === id),
      canTell: (s) => this.canTell(s),
      tell: (s, device, text) => this.tellFilesAdded(s, device, text),
    });
    this.starts = new Starts({
      openText: async (sealed, context) => {
        const keys = await this.keys();
        const creds = loadCredentials(this.home);
        if (!keys || !creds) throw new Error('no keys');
        return openSealed(sealed, creds.pc_device_id, keys.openingKey, context);
      },
      home: this.home,
      launcher: opts.launcher ?? null,
      notify: opts.notify ?? null,
      trust: this.trust,
      replay: this.replay,
      log: this.log,
      now: () => this.nowSec(),
      pc: () => {
        const creds = loadCredentials(this.home);
        return creds ? { id: creds.pc_device_id, name: pcName(creds.name) } : null;
      },
      session: (key) => this.sessions.get(key),
      addSession: (record) => {
        this.sessions.set(record.key, record);
        this.log.info('session_new', { session_id: record.session_id, adapter: record.adapter });
        this.flushCache();
      },
      queueAck: (ack) => {
        this.cache.pending_start_acks = [...this.cache.pending_start_acks.filter((a) => a.request_id !== ack.request_id), ack].slice(-50);
        this.flushCache();
        this.syncSoon(0);
      },
    });
    this.asks = new Asks({
      trust: this.trust,
      replay: this.replay,
      log: this.log,
      now: () => this.nowSec(),
      pcId: () => loadCredentials(this.home)?.pc_device_id ?? null,
      end: (sessionId) => this.endSession(sessionId),
      showCode: async (deviceName) => {
        const code = (await this.keys())?.code;
        return !!opts.showCode && !!code && opts.showCode(deviceName, code);
      },
      queueAck: (ack) => {
        this.cache.pending_ask_acks = [...this.cache.pending_ask_acks.filter((a) => a.request_id !== ack.request_id), ack].slice(-50);
        this.flushCache();
        // At the desk with nothing shared, the next look sends it.
        this.syncSoon(0);
        if (!this.sharing()) this.lookAtStarts();
      },
    });
    this.cache = loadCache(this.home);
    for (const s of this.cache.sessions) {
      this.sessions.set(s.key, s);
      // Remembered from before this start, needing the person: its open question died with the old program (see buildSyncRequest).
      if (s.status === 'NEEDS_YOU' || s.status === 'PERMISSION' || s.status === 'QUESTION') this.restoredNeeds.add(s.key);
    }
    this.cloud = new CloudClient({ fetch: opts.fetch, onNetworkError: (info) => this.log.warn('network_error', { ...info }) });
    this.seenMs = { prompt: opts.amberlight?.promptMs ?? SEEN_PROMPT_MS, batch: opts.amberlight?.batchMs ?? SEEN_BATCH_MS };
    const seenDirs = this.config.read_amberlight ? (opts.amberlight?.dirs ?? amberlightDirs()) : [];
    this.amberlight =
      seenDirs.length > 0
        ? new AmberlightWatcher({
            dirs: seenDirs,
            clock: this.clock,
            scanMs: opts.amberlight?.scanMs ?? DEFAULT_SCAN_MS,
            claudeHome: opts.amberlight?.claudeHome ?? defaultClaudeHome(),
            onChange: (changes) => this.onSeenChange(changes),
            onError: (e) => this.log.warn('amberlight_scan_failed', { code: errorCode(e) }),
          })
        : null;
    this.read = new ReadState({
      amber: this.amberlight,
      sessions: () => this.sessions.values(),
      clock: this.clock,
      log: this.log,
      onOwnChange: () => this.markDirty(),
    });
    this.read.remember(this.cache.applied_marks);
    this.lastDeskAt = this.clock();
    this.presence = opts.presence ?? NO_PRESENCE;
    this.channel = opts.channelFactory
      ? opts.channelFactory(this)
      : new PollingReplyChannel({
          intervalMs: this.config.poll_interval_seconds * 1000,
          fetchOnce: async () => {
            const creds = loadCredentials(this.home);
            if (!creds) throw new CloudError('not_paired');
            const r = await this.cloud.replies(creds.server_url, creds.token, this.seenMark);
            if (r.mark_key !== null) this.markKey = r.mark_key;
            // A phone was added or revoked since the last poll: fetch the list now, not at the next heartbeat.
            if (r.phones_mark !== null && r.phones_mark !== this.phonesMark) {
              if (this.phonesMark !== null) this.syncSoon(0);
              this.phonesMark = r.phones_mark;
            }
            return r;
          },
          sink: async (replies) => {
            this.listenActivityAt = this.clock();
            await this.processReplies(replies);
          },
          retryMs: (failures) => this.quickRetry(failures),
          onError: (e, n) => {
            if (n === 1 || n % 20 === 0) this.log.warn('poll_failed', { code: errorCode(e), failures: n });
          },
        });
    this.startedAt = this.clock();
    this.watchMs = {
      steady: opts.watch?.steadyMs ?? WATCH_STEADY_MS,
      idle: opts.watch?.idleMs ?? WATCH_IDLE_MS,
      setup: opts.watch?.setupMs ?? WATCH_SETUP_MS,
      looking: opts.watch?.lookingMs ?? WATCH_LOOKING_MS,
      retry: opts.watch?.retryMs ?? WATCH_RETRY_MS,
    };
    this.watcher = new ChangeWatcher({
      clock: this.clock,
      ...(opts.watch?.staleAfterMs !== undefined ? { staleAfterMs: opts.watch.staleAfterMs } : {}),
      intervalMs: () => this.watchIntervalMs(),
      retryMs: (failures) => this.quickRetry(failures),
      readMark: async () => {
        const creds = loadCredentials(this.home);
        if (!creds || this.markKey === null) return null;
        const mark = await this.cloud.readMark(creds.server_url, this.markKey);
        if (mark !== null) this.seenMark = mark;
        return mark;
      },
      sync: async () => {
        if (this.clock() < this.syncBackoffUntil) return null;
        if (!this.sharing()) return this.collectStarts();
        const r = await this.enqueueSync();
        return r.ok ? (r.mark ?? null) : null;
      },
      onBroken: (why) => {
        // Back to asking the database directly (the heartbeat and the reply poll), and say so.
        this.watchBroken = why;
        this.watchOffUntil = this.clock() + this.watchMs.retry;
        this.seenMark = null;
        this.log.warn('change_counter_off', { why, retry_minutes: Math.round(this.watchMs.retry / 60_000) });
        // Start the reply poll now, not at the next tick: something may be waiting for an answer.
        this.updateListening();
      },
      onError: (e, n) => {
        if (n === 1 || n % 20 === 0) this.log.warn('change_counter_read_failed', { code: errorCode(e), failures: n });
      },
    });
  }

  /** How soon to try again after `failures` in a row while someone is looking; null otherwise. */
  private quickRetry(failures: number): number | null {
    return this.clock() < this.lookingUntil ? (QUICK_RETRY_MS[failures - 1] ?? null) : null;
  }

  /** An upload someone is waiting for: a passing failure is retried quickly before it is given up. */
  private async retrying<T>(call: () => Promise<T>): Promise<T> {
    for (let failures = 1; ; failures++) {
      try {
        return await call();
      } catch (e) {
        const passing = e instanceof CloudError && (e.code === 'network' || e.code === 'timeout' || (e.status ?? 0) >= 500);
        const wait = passing && !this.stopped ? this.quickRetry(failures) : null;
        if (wait === null) throw e;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }

  /** How long until the next look at the change counter. */
  private watchIntervalMs(): number {
    const base = this.baseWatchMs();
    return this.clock() < this.lookingUntil ? Math.min(base, this.watchMs.looking) : base;
  }

  /**
   * The server said how long a person will keep looking (0: nobody). The most this can do is make
   * the next looks at the counter come sooner or later; it is not an instruction to do anything else.
   */
  private noteLooking(seconds: number): void {
    const s = Number.isFinite(seconds) ? Math.min(Math.max(0, seconds), MAX_LOOKING_SECONDS) : 0;
    this.lookingUntil = s > 0 ? this.clock() + s * 1000 : 0;
    this.watcher.repace();
  }

  private baseWatchMs(): number {
    const now = this.clock();
    if (!this.trust.list().some((p) => !p.revoked)) return now - this.startedAt < WATCH_SETUP_FOR_MS ? this.watchMs.setup : this.watchMs.idle;
    if (!this.wantsReplies()) return this.watchMs.idle;
    return now - this.listenActivityAt < WATCH_FAST_FOR_MS ? this.config.poll_interval_seconds * 1000 : this.watchMs.steady;
  }

  /** Something here can be answered from a phone, and it has not been silent for hours. */
  private wantsReplies(): boolean {
    return (
      !this.stopped &&
      this.sharing() &&
      this.isPaired() &&
      ([...this.waits.values()].some((w) => w.answerable && w.respond) || this.held.size > 0 || this.delivering.size > 0 || this.anyListenerWait()) &&
      this.clock() - this.listenActivityAt < this.config.max_listen_minutes * 60_000
    );
  }

  /** Watches the change counter whenever the server offers one; the old polling covers the rest. */
  private updateWatching(): void {
    // With folders offered for new sessions, the counter is watched at the desk too.
    const should = !this.stopped && (this.sharing() || this.foldersOffered) && this.isPaired() && this.markKey !== null && this.clock() >= this.watchOffUntil;
    if (should && !this.watcher.running) {
      this.watchBroken = null;
      this.watcher.start();
      this.log.info('change_counter_on');
    } else if (!should && this.watcher.running) {
      this.watcher.stop();
    }
    // A question that has just opened must not wait out an idle-length pause.
    this.watcher.repace();
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  async start(): Promise<void> {
    await this.listen();
    // Leave a config file with every setting in it, so there is something to edit.
    if (!fs.existsSync(statePath(this.home, 'config'))) saveConfig(this.home, this.config);
    this.presence.start();
    this.amberlight?.start();
    this.tickTimer = setInterval(() => this.tick(), this.tickMs);
    this.log.info('started', { pid: process.pid, strategy: this.config.stop_strategy });
  }

  /** Answers every held hook with `pass`, then closes everything. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const w of [...this.waits.values()]) this.finishWait(w, PASS, 'shutdown');
    this.channel.stop();
    this.watcher.stop();
    this.presence.stop();
    this.stopSeen();
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.flushCache();
    await new Promise<void>((resolve) => {
      if (!this.server) return resolve();
      this.server.close(() => resolve());
      // Let pending responses flush, then drop whatever is left.
      setTimeout(() => {
        for (const s of this.sockets) s.destroy();
      }, 100).unref();
    });
    this.server = null;
    this.log.info('stopped');
  }

  /** Test helper: behave as if the process died. No answers, sockets dropped. */
  crashForTest(): void {
    this.stopped = true;
    this.channel.stop();
    this.watcher.stop();
    this.presence.stop();
    this.stopSeen();
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.syncTimer) clearTimeout(this.syncTimer);
    for (const w of this.waits.values()) if (w.timer) clearTimeout(w.timer);
    this.waits.clear();
    for (const s of this.sockets) s.destroy();
    this.server?.close();
    this.server = null;
  }

  private listen(): Promise<void> {
    if (process.platform !== 'win32' && fs.existsSync(this.pipe)) {
      // A socket file left by a crash. If nobody answers on it, remove it.
      return new Promise<void>((resolve, reject) => {
        const probe = net.createConnection(this.pipe);
        probe.once('connect', () => {
          probe.destroy();
          reject(new Error('Another DashLamp companion is already running.'));
        });
        probe.once('error', () => {
          try {
            fs.unlinkSync(this.pipe);
          } catch {
            /* ignore */
          }
          this.listenNow().then(resolve, reject);
        });
      });
    }
    return this.listenNow();
  }

  private listenNow(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = net.createServer((sock) => this.onConnection(sock));
      server.once('error', (e: NodeJS.ErrnoException) => {
        reject(
          e.code === 'EADDRINUSE' ? new Error('Another DashLamp companion is already running.') : e,
        );
      });
      server.listen(this.pipe, () => {
        if (process.platform !== 'win32') {
          try {
            fs.chmodSync(this.pipe, 0o600);
          } catch {
            /* best effort */
          }
        }
        this.server = server;
        resolve();
      });
    });
  }

  private onConnection(sock: net.Socket): void {
    this.sockets.add(sock);
    let closed = false;
    const closeCbs: (() => void)[] = [];
    const conn: Conn = {
      get closed() {
        return closed;
      },
      onClose: (cb) => {
        if (closed) cb();
        else closeCbs.push(cb);
      },
    };
    sock.on('close', () => {
      closed = true;
      this.sockets.delete(sock);
      for (const cb of closeCbs.splice(0)) cb();
    });
    sock.on('error', () => undefined);
    const readTimer = setTimeout(() => sock.destroy(), REQUEST_READ_TIMEOUT_MS);
    const chunks: Buffer[] = [];
    let size = 0;
    let handled = false;
    sock.on('data', (chunk: Buffer) => {
      if (handled) return;
      const nl = chunk.indexOf(0x0a);
      chunks.push(nl === -1 ? chunk : chunk.subarray(0, nl));
      size += chunk.length;
      if (nl === -1) {
        if (size > MAX_REQUEST_BYTES) {
          handled = true;
          clearTimeout(readTimer);
          this.log.warn('request_too_large', { bytes: size });
          sock.end(JSON.stringify(PASS) + '\n');
        }
        return;
      }
      handled = true;
      clearTimeout(readTimer);
      let msg: unknown;
      try {
        msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        msg = null;
      }
      void this.dispatch(msg, conn).then(
        (res) => {
          if (!sock.destroyed) sock.end(JSON.stringify(res) + '\n');
        },
        (e) => {
          this.log.error('dispatch_failed', { code: errorCode(e) });
          if (!sock.destroyed) sock.end(JSON.stringify(PASS) + '\n');
        },
      );
    });
  }

  private async dispatch(msg: unknown, conn: Conn): Promise<HookResult | CommandResponse> {
    if (isPlainObject(msg) && msg.t === 'cmd') return this.handleCommand(msg as CompanionCommand);
    const req = parseHookRequest(msg);
    if (!req) return PASS;
    try {
      return await this.handleHook(req, conn);
    } catch (e) {
      this.log.error('hook_failed', { event: req.event, code: errorCode(e) });
      return PASS;
    }
  }

  // -------------------------------------------------------------------------
  // Time and away state
  // -------------------------------------------------------------------------

  private nowSec(): number {
    return Math.floor(this.clock() / 1000);
  }

  isAway(): boolean {
    if (this.manualAway) return true;
    // Where presence can be read, touching the keyboard or mouse counts as being at the desk.
    const p = this.presence.snapshot();
    if (p) this.lastDeskAt = Math.max(this.lastDeskAt, p.at - p.idleMs);
    return this.clock() - this.lastDeskAt >= this.config.away_after_minutes * 60_000;
  }

  /** Is anything sent to the queue right now? Always, unless the person chose "nothing while I am at the desk". */
  private sharing(): boolean {
    return this.awayNow || this.config.share_at_desk;
  }

  /**
   * Does a hold take anything away from the desk? Only a blocking Stop hook does: while it holds,
   * the session cannot be typed into. A background (rewake) Stop hook blocks nothing. A permission
   * prompt or a question box blocks nothing either: Claude Code runs the PermissionRequest hook and
   * shows its own dialog at the desk at the same moment, takes whichever answers first, and closes
   * the other (it withdraws the dialog, or stops the hook). Tried with the real program on
   * December 19, 2026; test/real-claude.test.ts repeats it on request.
   */
  private blocksDesk(w: Wait): boolean {
    return w.kind === 'stop' && w.mode !== 'rewake';
  }

  /** Applies an away change the clock has caused since the last look. */
  private refreshAway(): void {
    const away = this.isAway();
    if (away === this.awayNow) return;
    if (away) this.becameAway(this.manualAway ? 'manual' : 'idle');
    else this.backAtDesk('tick');
  }

  private tick(): void {
    if (this.stopped) return;
    this.refreshAway();
    if (this.sharing() && this.isPaired()) {
      const since = this.clock() - this.lastSyncAttemptAt;
      // Until a phone is trusted there is nothing to poll for, so the list of phones is fetched
      // often: the "Is this device yours?" box should follow pairing by seconds, not minutes.
      // While the change counter is watched and nothing is owed to the server, there is no
      // heartbeat: the server asks this PC to check in when someone looks (it moves the counter).
      const calm = this.watcher.running && this.lastSyncError === null && this.cache.pending_acks.length === 0 && this.cache.pending_start_acks.length === 0 && this.cache.pending_ask_acks.length === 0;
      const every = calm
        ? this.wantsReplies()
          ? SAFETY_SYNC_WAITING_S
          : SAFETY_SYNC_IDLE_S
        : this.trust.list().some((p) => !p.revoked)
          ? this.config.heartbeat_seconds
          : Math.min(this.config.heartbeat_seconds, SETUP_SYNC_SECONDS);
      if (since >= every * 1000) this.syncSoon();
    }
    if (this.sharing() && this.isPaired() && this.escalationDue()) this.syncSoon(0);
    this.updateWatching();
    this.pumpListeners();
    this.lookAtStarts();
    if (this.pendingDeskSync && this.clock() >= this.syncBackoffUntil) this.sendDeskSync();
    if (this.clock() - this.lastPruneAt > 600_000) {
      this.lastPruneAt = this.clock();
      this.replay.prune(this.nowSec());
      this.pruneSessions();
    }
    this.updateListening();
  }

  /**
   * Something that needs the person (or a failure) has just waited ten minutes and no sync has been made
   * since: the cloud decides whether to push the phone on a sync, so make one (contract section 6, level 1).
   */
  private escalationDue(): boolean {
    const now = this.nowSec();
    const lastSync = Math.floor(this.lastSyncAttemptAt / 1000);
    const due = (since: number): boolean => now - since >= C.LONG_TURN_SECONDS && now - since < C.LONG_TURN_SECONDS * 3 && lastSync < since + C.LONG_TURN_SECONDS;
    for (const w of this.waits.values()) {
      const st = this.sessions.get(w.session_key)?.status;
      if ((st === 'NEEDS_YOU' || st === 'PERMISSION' || st === 'QUESTION') && due(w.opened_at)) return true;
    }
    for (const e of this.amberlight?.entries() ?? []) {
      if ((e.label === 'NEEDS YOU' || e.label === 'FAILED') && due(e.since)) return true;
    }
    return false;
  }

  private becameAway(reason: 'manual' | 'idle'): void {
    this.awayNow = true;
    this.listenActivityAt = this.clock();
    this.log.info('away_on', { reason });
    this.syncSoon(0);
    this.updateListening();
  }

  /**
   * The user is at the desk. Away turns off, and hooks that are holding the desk are answered
   * `pass` (blocking Stop hooks, permission and question waits) so their dialogs open there.
   * Background (rewake) Stop hooks do not block anything and stay open.
   *
   * Which hooks: where presence can be read, only those of the session the person just typed in
   * (`sessionKey`); the others stay in the queue until their own window comes to the front
   * (releaseFocusedDialogs), because being at the PC is not the same as looking at every session.
   * "away off" by hand, and PCs where presence cannot be read, release everything, as before.
   *
   * With share_at_desk off, one last sync tells the server, built before anything typed at the
   * desk is recorded; after that nothing is sent until the user is away again.
   */
  private backAtDesk(reason: string, sessionKey?: string): void {
    const wasAway = this.awayNow;
    this.awayNow = false;
    const all = reason === 'manual' || this.presence.snapshot() === null;
    let released = 0;
    for (const w of [...this.waits.values()]) {
      if (!w.respond) continue;
      if (this.blocksDesk(w)) {
        if (!all && w.session_key !== sessionKey) continue;
      } else if (this.config.share_at_desk || w.kind === 'stop') {
        // Holds nothing at the desk, and may stay answerable from the phone.
        continue;
      }
      // share_at_desk off: nothing stays shared once the person is back, dialogs included.
      this.finishWait(w, PASS, 'desk_release');
      released++;
    }
    if (wasAway || released > 0) this.log.info('away_off', { reason, released });
    if (wasAway && this.isPaired()) {
      if (this.config.share_at_desk) {
        this.syncSoon(0);
      } else {
        this.pendingDeskSync = this.buildSyncRequest(false);
        this.sendDeskSync();
      }
    }
    this.updateListening();
  }

  private deskSyncAttempts = 0;

  private sendDeskSync(): void {
    const body = this.pendingDeskSync;
    if (!body) return;
    this.pendingDeskSync = null;
    this.deskSyncAttempts++;
    void this.enqueueSync(body).then((r) => {
      // Retry the same body (never a newer one: that could carry what was typed at the desk).
      if (r.ok || r.error === 'not_paired' || this.awayNow || this.deskSyncAttempts >= 5) {
        this.deskSyncAttempts = 0;
        return;
      }
      this.pendingDeskSync = body;
    });
  }

  private deskActivity(sessionKey?: string): void {
    this.manualAway = false;
    this.lastDeskAt = this.clock();
    this.backAtDesk('prompt', sessionKey);
  }

  setAway(on: boolean): void {
    if (on) {
      this.manualAway = true;
      if (!this.awayNow) this.becameAway('manual');
    } else {
      this.manualAway = false;
      this.lastDeskAt = this.clock();
      this.backAtDesk('manual');
    }
  }

  private updateListening(): void {
    // The reply poll asks the database every few seconds. It is only for when the change counter
    // cannot be used; while that is watched, a reply shows up as the counter moving.
    const should = this.wantsReplies() && !this.watcher.running;
    this.watcher.repace();
    if (should && !this.channel.running) {
      this.channel.start();
      this.log.info('listening_on');
    } else if (!should && this.channel.running) {
      this.channel.stop();
      this.log.info('listening_off');
    }
  }

  /** Would a reply sent now be picked up within seconds? */
  get listening(): boolean {
    return this.channel.running || (this.watcher.running && this.wantsReplies());
  }

  /** How replies are being looked for: the cached change counter, or the database directly. */
  get replyPath(): 'counter' | 'polling' {
    return this.watcher.running ? 'counter' : 'polling';
  }

  get running(): boolean {
    return !this.stopped && this.server !== null;
  }

  private isPaired(): boolean {
    return loadCredentials(this.home) !== null;
  }

  /** Holding a hook only makes sense if a reply could ever arrive: paired, with a trusted phone. */
  private canBeAnswered(): boolean {
    return this.isPaired() && this.trust.list().some((p) => !p.revoked);
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  private session(req: HookRequest, facts: HookFacts): SessionRecord {
    const key = `${req.adapter}:${facts.toolSessionId}`;
    this.restoredNeeds.delete(key);
    let s = this.sessions.get(key);
    const now = this.nowSec();
    if (!s) {
      s = {
        key,
        session_id: C.newId(),
        adapter: req.adapter,
        project_slug: facts.cwd ? C.slug(facts.cwd) : 'unknown',
        title: C.clean(folderName(facts.cwd), C.CAPS.title).text,
        title_source: 'folder',
        status: 'IDLE',
        last_event_seq: 0,
        shown_rule_ids: [],
        updated_at: now,
        prompted: false,
      };
      this.sessions.set(key, s);
      this.log.info('session_new', { session_id: s.session_id, adapter: req.adapter });
    } else if (s.status === 'DONE') {
      s.status = 'IDLE';
    }
    if (facts.sessionTitle && facts.sessionTitle.trim() !== '') {
      s.title = C.clean(facts.sessionTitle, C.CAPS.title).text;
      s.title_source = 'tool';
    }
    if (facts.brainTranscript) s.brain_transcript = facts.brainTranscript;
    if (facts.rootSessionId) s.root_session = facts.rootSessionId;
    // The conversation's first words name it; without its file, the latest ones do until the file is read.
    if (facts.firstPrompt && !s.titled_first && s.title_source !== 'tool') {
      s.titled_first = true;
      s.title_source = 'folder';
      this.nameFromPrompt(s, facts.firstPrompt);
    }
    if (facts.latestPrompt) this.nameFromPrompt(s, typedPart(facts.latestPrompt));
    if (facts.transcriptPath) s.transcript_path = facts.transcriptPath;
    // The folder is the one the session started in; later hooks can report where a command moved to, which must not widen it.
    if (facts.cwd && (!s.folder || (req.event === 'SessionStart' && (facts.source === 'startup' || facts.source === 'resume')))) s.folder = facts.cwd;
    if (s.device_start) s.device_start.heard = true;
    s.updated_at = now;
    this.markDirty();
    return s;
  }

  /** The person's words name a session that has only its folder's name, and are what it was last asked. */
  private nameFromPrompt(s: SessionRecord, typed: string): void {
    if (typed === '') return;
    const firstLine = typed.split(/\r?\n/)[0] ?? '';
    if (s.title_source === 'folder' && firstLine !== '') {
      s.title = C.clean(firstLine, C.CAPS.title).text;
      s.title_source = 'prompt';
    }
    s.current_task = C.clean(typed, C.CAPS.currentTask).text;
  }

  /** Adds what the person asked to the conversation built from hook calls (see SessionRecord.hook_turns). */
  private keepTurn(s: SessionRecord, typed: string, continued: boolean): void {
    if (typed === '') return;
    const text = C.scrub(typed.slice(0, C.CONVERSATION_TURN_CHARS)).text;
    const turns = (s.hook_turns ??= []);
    // A continuation (a reply from a device) stops again with the same latest words: not a new turn.
    if (continued && turns[turns.length - 1]?.text === text) return;
    turns.push({ text, at: this.nowSec() });
    if (turns.length > MAX_HOOK_TURNS) turns.splice(0, turns.length - MAX_HOOK_TURNS);
    this.markDirty();
  }

  private setStatus(s: SessionRecord, status: SessionStatus): void {
    if (s.status === status) return;
    s.status = status;
    s.updated_at = this.nowSec();
    this.markDirty();
    if (this.sharing()) this.syncSoon();
  }

  private pruneSessions(): void {
    const now = this.nowSec();
    for (const [key, s] of this.sessions) {
      const age = now - s.updated_at;
      const hasWait = [...this.waits.values()].some((w) => w.session_key === key);
      if (hasWait) continue;
      // (Sessions with an open wait were skipped above.) A stopped session no hook is holding open cannot be answered from anywhere but its own window, and
      // Claude Code does not always say when a conversation is closed: after a day it is forgotten like a
      // finished one. If it is still open, its next event lists it again.
      // One whose listener is still alive can be answered, so it is kept until the listener's own limit.
      if (((s.status === 'DONE' || s.status === 'IDLE') && age > 24 * 3600 && !(s.status === 'IDLE' && this.registrationOf(s))) || age > SESSION_FORGET_SECONDS) {
        this.sessions.delete(key);
        this.cache.forgotten = [...this.cache.forgotten.filter((k) => k !== key), key].slice(-2000);
      }
    }
    this.markDirty();
  }

  // -------------------------------------------------------------------------
  // Sessions seen through Amberlight (amberlight.ts)
  // -------------------------------------------------------------------------

  private stopSeen(): void {
    this.amberlight?.stop();
    if (this.listenerGrace) clearTimeout(this.listenerGrace);
    this.listenerGrace = null;
    if (this.seenPromptTimer) clearTimeout(this.seenPromptTimer);
    if (this.seenBatchTimer) clearTimeout(this.seenBatchTimer);
    this.seenPromptTimer = null;
    this.seenBatchTimer = null;
  }

  /** DashLamp's own hook already tracks this session, so it is listed from there and can be answered. */
  private isHooked(sessionId: string, adapter: string): boolean {
    if (this.sessions.has(`${adapter}:${sessionId}`)) return true;
    for (const s of this.sessions.values()) if (s.session_id === sessionId) return true;
    return false;
  }

  /** Seen sessions that no hook of ours tracks, newest first. */
  private seenOnly(): SeenEntry[] {
    if (!this.amberlight) return [];
    return this.amberlight
      .entries()
      .filter((e) => !this.isHooked(e.session_id, e.adapter))
      .sort((a, b) => b.updated_at - a.updated_at || (a.session_id < b.session_id ? -1 : 1));
  }

  /**
   * The status files changed. Only sessions without a hook of ours matter. Entering or leaving the
   * needs-you state is synced within a second or so, since someone may want to know; anything else
   * (working or idle, a new title) is gathered for a minute, because every sync wakes the hosted
   * database. A sync, whatever caused it, carries every change made so far.
   */
  private onSeenChange(changes: SeenChange[]): void {
    if (this.stopped) return;
    const counts = `${this.amberlight?.entries().filter((e) => e.adapter !== 'browser').length ?? 0}/${this.amberlight?.entries().filter((e) => e.adapter === 'browser').length ?? 0}`;
    if (counts !== this.seenCounts) {
      this.seenCounts = counts;
      this.log.info('amberlight_seen', { sessions_and_tabs: counts });
    }
    // A hooked session counts only while nothing of ours is open for it and it is not working: then Amberlight's word on it is what is uploaded.
    const relevant = changes.filter((c) => {
      if (!this.isHooked(c.session_id, c.adapter)) return true;
      const mine = this.sessions.get(`${c.adapter}:${c.session_id}`) ?? [...this.sessions.values()].find((x) => x.session_id === c.session_id);
      if (!mine) return true;
      return mine.status !== 'WORKING' && ![...this.waits.values()].some((w) => w.session_key === mine.key);
    });
    if (relevant.length === 0) return;
    this.seenDirty = true;
    if (relevant.some((c) => c.attentionChanged)) {
      if (this.seenPromptTimer) return;
      this.seenPromptTimer = setTimeout(() => {
        this.seenPromptTimer = null;
        if (this.seenDirty) this.syncSoon(0);
      }, this.seenMs.prompt);
      this.seenPromptTimer.unref();
      return;
    }
    if (this.seenBatchTimer) return;
    this.seenBatchTimer = setTimeout(() => {
      this.seenBatchTimer = null;
      if (this.seenDirty) this.syncSoon(0);
    }, this.seenMs.batch);
    this.seenBatchTimer.unref();
  }

  /** A seen session as the conversation code wants it, when it has a conversation file to read. */
  private seenSessionRecord(sessionId: string): SessionRecord | undefined {
    const e = this.seenOnly().find((x) => x.session_id === sessionId);
    return e && this.amberlight ? seenRecord(e, this.amberlight.transcriptOf(e)) : undefined;
  }

  private seenSummary(): { state: 'off' | 'not_found' | 'on'; sessions: number; tabs: number } {
    if (!this.amberlight) return { state: 'off', sessions: 0, tabs: 0 };
    if (!this.amberlight.found) return { state: 'not_found', sessions: 0, tabs: 0 };
    const seen = this.seenOnly();
    return { state: 'on', sessions: seen.filter((e) => e.adapter !== 'browser').length, tabs: seen.filter((e) => e.adapter === 'browser').length };
  }

  // -------------------------------------------------------------------------
  // Hooks
  // -------------------------------------------------------------------------

  async handleHook(req: HookRequest, conn: Conn): Promise<HookResult> {
    if (this.stopped) return PASS;
    this.refreshAway();
    const facts = hookFacts(req.adapter, req.payload);
    if (!facts.toolSessionId) return PASS;
    if (req.adapter === 'antigravity') await this.readAntigravity(req, facts);
    switch (req.event) {
      case 'SessionStart':
        return this.onSessionStart(req, facts);
      case 'UserPromptSubmit':
        return this.onPrompt(req, facts);
      case 'Stop':
        return this.onStop(req, facts, conn);
      case 'PermissionRequest':
        return this.onPermission(req, facts, conn);
      case 'AskUserQuestion':
        return this.onQuestion(req, facts, conn);
      case 'Notification':
        return this.onNotification(req, facts);
      case 'SessionEnd':
        return this.onSessionEnd(req, facts);
      default:
        return PASS;
    }
  }

  /** Adds what the hook payload does not carry from the conversation file it names. */
  private async readAntigravity(req: HookRequest, facts: HookFacts): Promise<void> {
    const file = antigravityTranscript(req.payload.transcriptPath, facts.toolSessionId!);
    if (!file) return;
    const { first, said } = await antigravitySummary(file);
    facts.brainTranscript = file;
    if (first) facts.firstPrompt = first;
    facts.lastMessage = said;
  }

  private onSessionStart(req: HookRequest, facts: HookFacts): HookResult {
    const s = this.session(req, facts);
    s.turn_since ??= this.clock();
    this.noteSurface(s, req);
    if (facts.source === 'clear' || facts.source === 'compact') {
      // The agent's context was reset, so it no longer knows what it was told.
      s.last_event_seq = 0;
      s.shown_rule_ids = [];
    }
    if (!canInjectContext(req.adapter)) return PASS;
    return this.syncBlockResult(s);
  }

  private onPrompt(req: HookRequest, facts: HookFacts): HookResult {
    // A prompt that is a phone reply waking this session is not desk activity (see wakeExpected).
    const key = `${req.adapter}:${facts.toolSessionId}`;
    const wakeUntil = this.wakeExpected.get(key);
    this.wakeExpected.delete(key); // one prompt only
    const wokenByReply = wakeUntil !== undefined && this.clock() <= wakeUntil;
    if (wokenByReply) {
      this.log.info('wake_prompt', { has_text: !!facts.prompt && facts.prompt.trim() !== '' });
    } else if (this.isStartPrompt(key, facts.prompt ?? '')) {
      // The words came from a device, not from someone at this PC.
      this.log.info('start_prompt', {});
    } else {
      // Release first and build the last sync before this prompt is recorded anywhere.
      this.deskActivity(key);
    }
    const s = this.session(req, facts);
    if (s.device_start) s.device_start.first_prompt_due = false;
    s.turn_since = this.clock();
    // This session is working again: its own stop (held in the background, or only recorded) is over.
    for (const w of [...this.waits.values()]) {
      if (w.session_key === s.key && w.kind === 'stop') this.finishWait(w, PASS, 'session_resumed', true);
    }
    delete s.said; // what it last said is answered
    // A wake carries the phone's reply, not a new task, so it names nothing.
    // A session started from a device opens with a fixed first line; the words under it are the task.
    const prompt = facts.prompt ?? '';
    const typed = wokenByReply ? '' : typedPart(C.START_FRAME_RE.exec(prompt)?.[2] ?? prompt);
    this.nameFromPrompt(s, typed);
    // A new prompt: any finish before it is no longer unread, and a new turn begins (its length is measured to the next stop).
    this.read.ownPrompt(s, this.nowSec());
    this.setStatus(s, 'WORKING');
    if (!canInjectContext(req.adapter)) return PASS;
    return this.syncBlockResult(s);
  }

  private isStartPrompt(key: string, prompt: string): boolean {
    const started = this.sessions.get(key)?.device_start;
    return !!started && started.first_prompt_due && C.START_FRAME_RE.test(prompt);
  }

  private syncBlockResult(s: SessionRecord): HookResult {
    const rules = this.cache.rules.filter(
      (r) => r.enabled && (r.project_slug === null || r.project_slug === s.project_slug),
    );
    const events = this.cache.events.filter((e) => e.project_slug === null || e.project_slug === s.project_slug);
    const out = C.syncBlock({ events, haveEventSeq: s.last_event_seq, rules, shownRuleIds: s.shown_rule_ids });
    s.last_event_seq = out.lastEventSeq;
    // Forget ids of rules that no longer exist, so the list cannot grow without bound.
    const live = new Set(this.cache.rules.map((r) => r.rule_id));
    s.shown_rule_ids = out.shownRuleIds.filter((id) => live.has(id));
    this.markDirty();
    if (!out.text) return PASS;
    return { t: 'result', action: 'context', text: out.text };
  }

  private onStop(req: HookRequest, facts: HookFacts, conn: Conn): Promise<HookResult> | HookResult {
    const s = this.session(req, facts);
    this.noteSurface(s, req);
    if (s.adapter === 'antigravity') s.stop_seq = (s.stop_seq ?? 0) + 1;
    if (facts.latestPrompt) this.keepTurn(s, typedPart(facts.latestPrompt), facts.continued === true);
    if (facts.deskSignal) {
      // The user stopped the agent at the desk.
      this.deskActivity(s.key);
    }
    // A new stop replaces whatever this session was waiting on.
    for (const w of [...this.waits.values()]) if (w.session_key === s.key) this.finishWait(w, PASS, 'superseded', true);

    this.lookForMadeFiles(s);
    const message = facts.lastMessage ?? '';
    const asked = message !== '' && C.asks(message);
    this.read.ownFinish(s, this.nowSec(), asked);
    this.setStatus(s, asked ? 'NEEDS_YOU' : 'IDLE');
    const mode = req.mode === 'rewake' ? 'rewake' : 'block';
    s.stop_mode = req.mode === 'listen' ? 'listen' : mode;
    if (facts.notWaiting) s.not_waiting = true;
    else delete s.not_waiting;
    // Files were added while the session worked, and no listener will carry the message: this stop does.
    if (s.drop_notes?.length && req.mode !== 'listen' && !facts.deskSignal && !facts.notWaiting && !this.registrationOf(s)) {
      const text = s.drop_notes.join('\n\n');
      this.forgetDropNotes(s, s.drop_notes.length);
      this.setStatus(s, 'WORKING');
      return { t: 'result', action: 'continue', text };
    }
    // notWaiting: the tool says the agent is not waiting for the person (Antigravity: background
    // work still running, or its own cap on hook continuations reached). Shown, never answerable.
    // mode 'listen': a standing listener (a separate program) does the waiting, so this hook only reports the stop.
    // With a live Antigravity sidecar the reply has its own road, so the stop is not held at all.
    const hold =
      req.mode !== 'listen' &&
      !this.sidecarRegistration(s) &&
      !facts.deskSignal &&
      !facts.notWaiting &&
      this.canBeAnswered() &&
      (mode === 'rewake' || this.config.stop_strategy === 'block-always' || this.awayNow);
    const wait = this.makeWait(s, 'stop', hold, message.slice(0, RAW_TEXT_LIMIT), {}, mode);
    if (!wait) return PASS;
    s.said = { excerpt: wait.excerpt, redactions: [...wait.redactions], incomplete: wait.incomplete, opened_at: wait.opened_at };
    if (!hold) {
      this.waits.set(wait.wait_event_id, wait);
      this.log.info('stop_recorded', { session_id: s.session_id, wait_event_id: wait.wait_event_id, ...(facts.notWaiting ? { not_waiting: true } : {}) });
      return PASS;
    }
    return this.hold(wait, conn, this.config.hold_timeouts.stop_seconds);
  }

  private onPermission(req: HookRequest, facts: HookFacts, conn: Conn): Promise<HookResult> | HookResult {
    const s = this.session(req, facts);
    // Held whenever a phone could answer. The normal permission dialog is showing at the desk at
    // the same time (see blocksDesk), so holding costs the desk nothing.
    if (!this.canBeAnswered() || !this.sharing()) return PASS;
    // A tool input the phone cannot be shown (not a JSON object) must not be allowed from the phone.
    const rawInput = req.payload['tool_input'];
    const inputHidden = rawInput !== undefined && rawInput !== null && !facts.toolInput;
    const wait = this.makeWait(
      s,
      'permission',
      true,
      permissionExcerpt(facts.toolInput).slice(0, RAW_TEXT_LIMIT),
      {
        tool: (facts.toolName ?? 'tool').slice(0, 1000),
        summary: permissionSummary(facts.toolName, facts.toolInput).slice(0, 20_000),
        // Marked here, from the call as it really is; a device with a lock asks once more before allowing it.
        ...riskMark(facts.toolName, facts.toolInput),
      },
      undefined,
      inputHidden,
    );
    if (!wait) return PASS;
    for (const w of [...this.waits.values()]) if (w.session_key === s.key) this.finishWait(w, PASS, 'superseded', true);
    this.setStatus(s, 'PERMISSION');
    return this.hold(wait, conn, this.config.hold_timeouts.permission_seconds);
  }

  private onQuestion(req: HookRequest, facts: HookFacts, conn: Conn): Promise<HookResult> | HookResult {
    const s = this.session(req, facts);
    if (!this.canBeAnswered() || !this.sharing()) return PASS;
    const original = facts.questions ?? [];
    if (original.length === 0) return PASS;
    // Shorten (scrub first, then cap) so the detail fits its 2000-character cap; core's validator
    // drops option descriptions if it still does not fit. Try a terser form before giving up.
    const shorten = (qLen: number, labelLen: number, descLen: number | null): QuestionSpec[] =>
      original.map((q) => ({
        question: C.clean(q.question, qLen).text,
        ...(q.header !== undefined ? { header: C.clean(q.header, 40).text } : {}),
        options: q.options.map((o) => ({
          label: C.clean(o.label, labelLen).text,
          ...(descLen !== null && o.description !== undefined ? { description: C.clean(o.description, descLen).text } : {}),
        })),
        ...(q.multiSelect !== undefined ? { multiSelect: q.multiSelect } : {}),
      }));
    const excerpt = questionsExcerpt(original).slice(0, RAW_TEXT_LIMIT);
    const wait =
      this.makeWait(s, 'question', true, excerpt, { questions: shorten(300, 80, 160) }) ??
      this.makeWait(s, 'question', true, excerpt, { questions: shorten(100, 30, null) });
    if (!wait) return PASS; // cannot be shown on the phone; the desk handles it
    wait.originalQuestions = original;
    for (const w of [...this.waits.values()]) if (w.session_key === s.key) this.finishWait(w, PASS, 'superseded', true);
    this.setStatus(s, 'QUESTION');
    return this.hold(wait, conn, this.config.hold_timeouts.question_seconds);
  }

  private onNotification(req: HookRequest, facts: HookFacts): HookResult {
    const s = this.session(req, facts);
    const hasWait = [...this.waits.values()].some((w) => w.session_key === s.key && w.answerable);
    if (!hasWait) {
      if (facts.notificationType === 'permission_prompt') this.setStatus(s, 'PERMISSION');
      else if (facts.notificationType === 'idle_prompt') this.setStatus(s, 'IDLE');
    }
    return PASS;
  }

  private onSessionEnd(req: HookRequest, facts: HookFacts): HookResult {
    const s = this.session(req, facts);
    for (const w of [...this.waits.values()]) if (w.session_key === s.key) this.finishWait(w, PASS, 'session_end', true);
    this.dropHeld(s.key, 'no_such_wait');
    this.setStatus(s, 'DONE');
    return PASS;
  }

  // -------------------------------------------------------------------------
  // Waits
  // -------------------------------------------------------------------------

  /**
   * Builds a wait from raw text through core's upload validator, which sanitizes, scrubs and caps
   * every field and marks the wait incomplete if any of that changed the text. What is kept in
   * memory is exactly what is uploaded and what the phone will see. Null if invalid.
   */
  private makeWait(
    s: SessionRecord,
    kind: WaitKind,
    answerable: boolean,
    rawExcerpt: string,
    rawDetail: WaitSnapshot['detail'],
    mode?: 'block' | 'rewake',
    incomplete = false,
  ): Wait | null {
    const snap = C.cleanWait({
      wait_event_id: C.newId(),
      session_id: s.session_id,
      kind,
      answerable,
      assistant_excerpt: rawExcerpt,
      detail: rawDetail,
      redactions: [],
      incomplete,
      opened_at: this.nowSec(),
    });
    if (!snap) {
      this.log.warn('wait_invalid', { session_id: s.session_id, kind });
      return null;
    }
    return {
      wait_event_id: snap.wait_event_id,
      session_key: s.key,
      session_id: s.session_id,
      kind,
      answerable,
      ...(mode ? { mode } : {}),
      excerpt: snap.assistant_excerpt,
      detail: snap.detail,
      redactions: uniq(snap.redactions),
      incomplete: snap.incomplete,
      opened_at: snap.opened_at,
    };
  }

  private hold(wait: Wait, conn: Conn, timeoutSeconds: number): Promise<HookResult> {
    return new Promise<HookResult>((resolve) => {
      wait.respond = resolve;
      wait.timer = setTimeout(() => this.onHoldTimeout(wait.wait_event_id), Math.max(1, timeoutSeconds * 1000));
      this.waits.set(wait.wait_event_id, wait);
      this.listenActivityAt = this.clock();
      this.log.info('wait_open', {
        wait_event_id: wait.wait_event_id,
        session_id: wait.session_id,
        kind: wait.kind,
        mode: wait.mode,
        redactions: wait.redactions.length,
        incomplete: wait.incomplete,
      });
      conn.onClose(() => this.withdraw(wait.wait_event_id));
      if (this.sharing()) this.syncSoon(0);
      this.updateListening();
    });
  }

  /**
   * The hook's connection closed: Claude Code stopped the hook process. For a permission prompt or
   * a question box that means it was answered (or dismissed) at the desk, and the session carries
   * on; if it was interrupted instead, the next event or the idle notification corrects the status.
   */
  private withdraw(id: string): void {
    const w = this.waits.get(id);
    if (!w || !w.respond) return;
    const respond = w.respond;
    w.respond = undefined;
    this.removeWait(w);
    respond(PASS); // nobody is listening; this only settles the pending promise
    const s = this.sessions.get(w.session_key);
    if (s) this.setStatus(s, w.kind === 'stop' ? 'IDLE' : 'WORKING');
    this.log.info('wait_withdrawn', { wait_event_id: id, kind: w.kind });
    if (this.sharing()) this.syncSoon();
    this.updateListening();
  }

  private onHoldTimeout(id: string): void {
    const w = this.waits.get(id);
    if (!w) return;
    this.log.info('wait_timeout', { wait_event_id: id, kind: w.kind });
    this.finishWait(w, PASS, 'timeout');
  }

  private removeWait(w: Wait): void {
    if (w.timer) clearTimeout(w.timer);
    w.timer = undefined;
    this.waits.delete(w.wait_event_id);
  }

  /**
   * Answers a held wait (if a hook is still holding it) and closes it. A stop that ends without an
   * answer is kept as a non-answerable record so the phone still shows it, unless `drop` is set.
   */
  private finishWait(w: Wait, result: HookResult, why: string, drop = false): void {
    const respond = w.respond;
    w.respond = undefined;
    this.removeWait(w);
    respond?.(result);
    if (respond) this.log.info('wait_closed', { wait_event_id: w.wait_event_id, kind: w.kind, why, action: result.action });
    if (!drop && w.kind === 'stop' && result.action === 'pass' && why !== 'shutdown') {
      // Same id: the phone sees the same item turn read-only.
      const record: Wait = { ...w, answerable: false };
      delete record.respond;
      delete record.timer;
      this.waits.set(record.wait_event_id, record);
    }
    if (this.sharing() || why === 'delivered') this.syncSoon();
    this.updateListening();
  }

  // -------------------------------------------------------------------------
  // Replies
  // -------------------------------------------------------------------------

  /** Verifies and applies replies one at a time, in order. */
  processReplies(replies: unknown[]): Promise<void> {
    const batch = replies.slice(0, MAX_REPLIES_PER_BATCH);
    const run = async (): Promise<void> => {
      const creds = loadCredentials(this.home);
      if (!creds) return;
      for (const r of batch) {
        try {
          await this.processOne(r, creds);
        } catch (e) {
          this.log.error('reply_processing_failed', { code: errorCode(e) });
        }
      }
      if (this.cache.pending_acks.length > 0) this.syncSoon();
    };
    const p = this.replyChain.then(run, run);
    this.replyChain = p;
    return p;
  }

  private async processOne(raw: unknown, creds: Credentials): Promise<void> {
    const replyId = extractReplyId(raw);
    // A reply already held or being delivered, sent again by the server because it has no answer yet: nothing more to say.
    if (replyId && ([...this.held.values()].some((h) => h.reply_id === replyId) || [...this.delivering.values()].some((d) => d.reply_id === replyId))) return;
    const listenerWaits = this.listenerWaits();
    const result = await C.verify(raw, {
      pcDeviceId: creds.pc_device_id,
      nowSeconds: this.nowSec(),
      phones: this.trust.list().map((p) => ({ device_id: p.device_id, name: p.name, jwk: p.jwk, revoked: p.revoked === true })),
      hasSeen: (id) => this.replay.has(id),
      openWaits: [...this.waits.values()]
        .filter((w) => w.answerable && w.respond)
        .concat([...listenerWaits.values()])
        .map((w) => ({
          wait_event_id: w.wait_event_id,
          session_id: w.session_id,
          kind: w.kind,
          assistant_excerpt: w.excerpt,
          detail: w.detail,
          incomplete: w.incomplete,
        })),
    });
    if (!result.ok) {
      this.reject(replyId, result.reason);
      return;
    }
    const env = result.envelope;
    // Verification awaited; make sure nothing changed in the meantime.
    if (this.replay.has(env.reply_id)) return this.reject(env.reply_id, 'replayed');
    const phone = this.trust.get(env.device_id);
    // A device with its lock on proves a recent unlock, and for a high-risk allow, this very answer.
    const risky = env.action === 'permission_allow' && this.waits.get(env.wait_event_id)?.detail.risk ? env : undefined;
    const locked = await unlockRefusal(this.trust, env.device_id, isPlainObject(raw) ? raw.proof : undefined, this.nowSec(), risky);
    if (locked) return this.reject(env.reply_id, locked);
    if (this.replay.has(env.reply_id)) return this.reject(env.reply_id, 'replayed');
    const standing = listenerWaits.get(env.wait_event_id);
    if (standing && standing.session_id === env.session_id) return this.replyToListener(standing, env, phone?.name ?? 'your phone');
    const wait = this.waits.get(env.wait_event_id);
    if (!wait || !wait.respond || !wait.answerable || wait.session_id !== env.session_id) {
      return this.reject(env.reply_id, 'no_such_wait');
    }
    const hookResult = this.resultFor(wait, env, phone?.name ?? 'your phone');
    if (!hookResult) return this.reject(env.reply_id, 'payload_invalid');

    // Record the id on disk before anything reaches the hook, so a crash cannot allow a replay.
    this.replay.add(env.reply_id, env.expires_at + C.MAX_CLOCK_SKEW_SECONDS);
    const s = this.sessions.get(wait.session_key);
    // A reply that carries the session on starts a new turn for the files it makes.
    if (s && wait.kind === 'stop' && hookResult.action !== 'pass') s.turn_since = this.clock();
    if (wait.kind === 'stop' && wait.mode === 'rewake' && hookResult.action !== 'pass') {
      this.wakeExpected.set(wait.session_key, this.clock() + Daemon.WAKE_WINDOW_MS);
    }
    this.finishWait(wait, hookResult, 'delivered');
    if (s) {
      if (hookResult.action === 'pass') {
        // "Leave it for when I am back": the stop stays visible, a permission or question goes back to the desk.
        if (wait.kind === 'stop') this.setStatus(s, 'IDLE');
      } else {
        this.setStatus(s, 'WORKING');
      }
    }
    this.queueAck({ reply_id: env.reply_id, result: 'delivered' });
    this.log.info('reply_delivered', {
      reply_id: env.reply_id,
      wait_event_id: env.wait_event_id,
      device_id: env.device_id,
      action: env.action,
    });
  }

  // -------------------------------------------------------------------------
  // Standing listeners (listeners.ts, adapter-claude-code/listener/PROTOCOL.md)
  // -------------------------------------------------------------------------

  /** The tool's own session id, the name a listener registers under. Null for a tool without listeners. */
  private toolId(s: SessionRecord): string | null {
    return s.adapter === 'claude-code' ? s.key.slice(s.adapter.length + 1) : null;
  }

  private noteSurface(s: SessionRecord, req: HookRequest): void {
    if (s.adapter === 'antigravity') s.app_conversation = isAppTranscript(req.payload.transcriptPath);
  }

  /**
   * An Antigravity app conversation while the DashLamp sidecar is running and able to send: it is
   * reached like a session with a standing listener. One whose last send failed is not.
   */
  private sidecarRegistration(s: SessionRecord): Registration | null {
    if (s.adapter !== 'antigravity' || !s.app_conversation) return null;
    const conversation = s.key.slice(s.adapter.length + 1);
    if (!CONVERSATION_ID_RE.test(conversation)) return null;
    const beat = this.sidecar.beat();
    if (!beat || !beat.ready || beat.failing) return null;
    return { session: conversation, pid: beat.pid, slot: sidecarSlot(conversation, s.stop_seq ?? 0), at: 0 };
  }

  /** The live registration of a session's listener (or Antigravity sidecar), read now. */
  private registrationOf(s: SessionRecord): Registration | null {
    if (s.adapter === 'antigravity') return this.sidecarRegistration(s);
    const tool = this.toolId(s);
    return tool === null ? null : this.files.read(tool);
  }

  /**
   * One wait for every session whose listener is registered and alive, in the form the phone signs:
   * a stop wait whose id is made from the slot, answerable, carrying what the session last said
   * (from the stop this program recorded, if it has one). A session with a held hook of its own
   * (a question, a permission, an old one-hour stop) keeps that instead. Keyed by wait id.
   */
  private listenerWaits(): Map<string, Wait> {
    const out = new Map<string, Wait>();
    if (!this.canBeAnswered()) return out;
    for (const s of this.sessions.values()) {
      const w = this.listenerWaitOf(s);
      if (w) out.set(w.wait_event_id, w);
    }
    return out;
  }

  private anyListenerWait(): boolean {
    for (const s of this.sessions.values()) if (this.listenerWaitOf(s)) return true;
    return false;
  }

  private listenerWaitOf(s: SessionRecord): Wait | null {
    if (s.status === 'DONE') return null;
    // One message at a time: a sidecar's next slot exists once this one has been sent.
    if (s.adapter === 'antigravity' && this.delivering.has(s.key)) return null;
    const reg = this.registrationOf(s);
    if (!reg) return null;
    // (Not for a sidecar: when it goes, the session is simply answered at the PC again.)
    if (!s.listened && s.adapter === 'claude-code') {
      s.listened = true;
      this.markDirty();
    }
    for (const w of this.waits.values()) if (w.session_key === s.key && w.respond) return null;
    const base = s.said;
    const snap = C.cleanWait({
      wait_event_id: slotWaitId(reg.session, reg.slot),
      session_id: s.session_id,
      kind: 'stop',
      answerable: true,
      assistant_excerpt: base?.excerpt ?? '',
      detail: {},
      redactions: base?.redactions ?? [],
      incomplete: base?.incomplete ?? false,
      opened_at: base?.opened_at ?? s.updated_at,
    });
    if (!snap) return null;
    return {
      wait_event_id: snap.wait_event_id,
      session_key: s.key,
      session_id: s.session_id,
      kind: 'stop',
      answerable: true,
      excerpt: snap.assistant_excerpt,
      detail: snap.detail,
      redactions: uniq(snap.redactions),
      incomplete: snap.incomplete,
      opened_at: snap.opened_at,
      listener: { tool: reg.session, slot: reg.slot },
    };
  }

  /** A verified reply for a standing listener's slot: delivered now, or held until the working session stops. */
  private replyToListener(w: Wait, env: ReplyEnvelope, deviceName: string): void {
    const s = this.sessions.get(w.session_key);
    if (!s || !w.listener) return this.reject(env.reply_id, 'no_such_wait');
    // Record the id on disk before anything reaches a session, so a crash cannot allow a replay.
    this.replay.add(env.reply_id, env.expires_at + C.MAX_CLOCK_SKEW_SECONDS);
    if (env.action === 'release') {
      // Nothing is being held open for "leave it", so there is nothing to release; the phone is told it is done.
      this.queueAck({ reply_id: env.reply_id, result: 'delivered' });
      return;
    }
    const text = typeof env.payload.text === 'string' ? env.payload.text : '';
    if (env.action !== 'reply' || text.trim() === '') return this.reject(env.reply_id, 'payload_invalid');
    const name = C.tidy(deviceName, C.CAPS.deviceName) || 'your phone';
    const entry: HeldReply = { reply_id: env.reply_id, session_key: s.key, text: C.agentText(name, text), at: this.nowSec() };
    if (s.status === 'WORKING') {
      this.dropHeld(s.key, 'no_such_wait'); // one per session, the newest wins
      this.held.set(s.key, entry);
      this.log.info('reply_held', { reply_id: env.reply_id, session_id: s.session_id });
      this.markDirty();
      return;
    }
    this.startDelivery(entry, w.listener.tool, w.listener.slot);
  }

  /** Where a session's messages are written: its listener's inbox, or the Antigravity sidecar's. */
  private outbox(sessionKey: string): ListenerFiles | SidecarFiles {
    return sessionKey.startsWith('antigravity:') ? this.sidecar : this.files;
  }

  private startDelivery(entry: HeldReply, tool: string, slot: string): void {
    if (!this.outbox(entry.session_key).deliver(tool, slot, entry.text)) {
      this.log.warn('delivery_not_written', { reply_id: entry.reply_id });
      this.queueAck({ reply_id: entry.reply_id, result: 'rejected', reason: 'no_such_wait' });
      return;
    }
    const s = this.sessions.get(entry.session_key);
    if (s) s.turn_since = this.clock();
    // The wake is the phone's reply, not a prompt typed at the desk (see wakeExpected).
    this.wakeExpected.set(entry.session_key, this.clock() + Daemon.WAKE_WINDOW_MS + DELIVERY_SECONDS * 1000);
    this.delivering.set(entry.session_key, { reply_id: entry.reply_id, session_key: entry.session_key, tool, slot, deadline: this.clock() + DELIVERY_SECONDS * 1000 });
    this.log.info('delivery_written', { reply_id: entry.reply_id });
  }

  private dropHeld(sessionKey: string, reason: ReplyRejection): void {
    const h = this.held.get(sessionKey);
    if (!h) return;
    this.held.delete(sessionKey);
    this.queueAck({ reply_id: h.reply_id, result: 'rejected', reason });
  }

  /**
   * Once a second while a reply is held or being delivered: hand a held reply to its session's
   * listener once the session has stopped and registered again; tell the phone "delivered" when a
   * delivery has been picked up, or take it back and say it was not after 30 seconds.
   */
  private pumpListeners(): void {
    // A listener that armed or went away changes what the phone may answer, so it is worth a sync.
    const armed = [...this.listenerWaits().keys()].sort().join(' ');
    if (armed !== this.armed) {
      this.armed = armed;
      this.listenActivityAt = this.clock(); // a reply may follow, so listen for one
      this.syncSoon();
    }
    if (this.held.size === 0 && this.delivering.size === 0 && ![...this.sessions.values()].some((s) => s.drop_notes?.length)) return;
    for (const [key, d] of [...this.delivering]) {
      const s = this.sessions.get(key);
      const sidecar = key.startsWith('antigravity:');
      if (!this.outbox(key).pending(d.tool, d.slot)) {
        this.delivering.delete(key);
        if (sidecar && this.sidecar.takeFailed(d.tool, d.slot)) {
          this.notDelivered(d);
          continue;
        }
        // The next message needs a new id for the phone to sign.
        if (sidecar && s) s.stop_seq = (s.stop_seq ?? 0) + 1;
        if (d.notes) {
          if (s) {
            this.forgetDropNotes(s, d.notes);
            this.setStatus(s, 'WORKING');
          }
          this.syncSoon();
          continue;
        }
        this.queueAck({ reply_id: d.reply_id, result: 'delivered' });
        // What the session last asked is answered: that recorded stop is over.
        for (const w of [...this.waits.values()]) if (w.session_key === key && w.kind === 'stop' && !w.respond) this.finishWait(w, PASS, 'session_resumed', true);
        if (s) delete s.said;
        if (s) this.setStatus(s, 'WORKING');
        this.log.info('reply_delivered', { reply_id: d.reply_id, via: 'listener' });
        this.syncSoon();
      } else if (this.clock() > d.deadline) {
        if (!sidecar) this.files.withdraw(d.tool, d.slot);
        else if (!this.sidecar.withdraw(d.tool, d.slot) && this.clock() <= d.deadline + SENDING_GRACE_SECONDS * 1000) continue;
        this.delivering.delete(key);
        this.notDelivered(d);
      }
    }
    for (const [key, h] of [...this.held]) {
      const s = this.sessions.get(key);
      if (!s || s.status === 'DONE' || this.nowSec() - h.at > HELD_REPLY_SECONDS) {
        this.dropHeld(key, 'no_such_wait');
        continue;
      }
      if (s.status === 'WORKING' || this.delivering.has(key)) continue;
      const reg = this.registrationOf(s);
      if (!reg) continue; // not registered again yet (or gone for good: it expires above)
      this.held.delete(key);
      this.startDelivery(h, reg.session, reg.slot);
    }
    this.pumpDropNotes();
    if (this.cache.pending_acks.length > 0) this.syncSoon();
  }

  private notDelivered(d: Delivering): void {
    // The files are on this PC either way; their message is kept and written again.
    if (d.notes) return;
    this.queueAck({ reply_id: d.reply_id, result: 'rejected', reason: 'no_such_wait' });
    this.log.warn('delivery_not_picked_up', { reply_id: d.reply_id });
    this.syncSoon();
  }

  // -------------------------------------------------------------------------
  // Files added from a device (drops.ts): how the session is told
  // -------------------------------------------------------------------------

  private keys(): Promise<PcKeys | null> {
    this.pcKeys ??= loadPcKeys(this.home).then((k) => {
      if (!k) this.log.error('pc_keys_unreadable');
      return k;
    });
    return this.pcKeys;
  }

  private heldStopWait(s: SessionRecord): Wait | undefined {
    return [...this.waits.values()].find((w) => w.session_key === s.key && w.kind === 'stop' && w.answerable && w.respond);
  }

  /** The same roads a reply has: a held stop, a standing listener, or a working session that will stop. */
  private canTell(s: SessionRecord): boolean {
    if (s.status === 'DONE') return false;
    if (this.heldStopWait(s)) return true;
    if (s.adapter === 'antigravity') return this.delivering.has(s.key) || !!this.registrationOf(s);
    if (s.adapter !== 'claude-code') return false;
    // A delivery in flight: its listener may have taken it and gone before we have looked again.
    if (this.delivering.has(s.key)) return true;
    return !!this.registrationOf(s) || s.status === 'WORKING' || s.status === 'PERMISSION' || s.status === 'QUESTION';
  }

  /** Tells a session files were added, under the same framing as a reply. True: it hears it when it stops. */
  private tellFilesAdded(s: SessionRecord, deviceName: string, text: string): boolean {
    const message = C.agentText(C.tidy(deviceName, C.CAPS.deviceName) || 'your phone', text);
    const wait = this.heldStopWait(s);
    if (wait) {
      s.turn_since = this.clock();
      if (wait.mode === 'rewake') this.wakeExpected.set(s.key, this.clock() + Daemon.WAKE_WINDOW_MS);
      this.finishWait(wait, { t: 'result', action: 'continue', text: message }, 'delivered');
      this.setStatus(s, 'WORKING');
      return false;
    }
    s.drop_notes = [...(s.drop_notes ?? []), message].slice(-10);
    this.listenActivityAt = this.clock();
    this.markDirty();
    return this.delivering.has(s.key) || s.status === 'WORKING' || s.status === 'PERMISSION' || s.status === 'QUESTION';
  }

  private forgetDropNotes(s: SessionRecord, n: number): void {
    const rest = (s.drop_notes ?? []).slice(n);
    if (rest.length > 0) s.drop_notes = rest;
    else delete s.drop_notes;
    this.markDirty();
  }

  /** Hands waiting "files were added" messages to sessions that have stopped and are listening. */
  private pumpDropNotes(): void {
    for (const s of this.sessions.values()) {
      const notes = s.drop_notes;
      if (!notes?.length) continue;
      if (s.status === 'DONE') {
        delete s.drop_notes;
        continue;
      }
      if (s.status === 'WORKING' || s.status === 'PERMISSION' || s.status === 'QUESTION' || this.delivering.has(s.key)) continue;
      const reg = this.registrationOf(s);
      if (!reg || !this.outbox(s.key).deliver(reg.session, reg.slot, notes.join('\n\n'))) continue;
      s.turn_since = this.clock();
      this.wakeExpected.set(s.key, this.clock() + Daemon.WAKE_WINDOW_MS + DELIVERY_SECONDS * 1000);
      this.delivering.set(s.key, { reply_id: '', session_key: s.key, tool: reg.session, slot: reg.slot, deadline: this.clock() + DELIVERY_SECONDS * 1000, notes: notes.length });
    }
  }

  private reject(replyId: string | null, reason: ReplyRejection): void {
    this.log.warn('reply_rejected', { reply_id: replyId, reason });
    if (!replyId) return;
    // A reply we already acknowledged as delivered, re-sent before the server saw that ack:
    // say nothing more, so the server is not told two different things.
    if (reason === 'replayed' && this.cache.pending_acks.some((a) => a.reply_id === replyId && a.result === 'delivered')) {
      return;
    }
    this.queueAck({ reply_id: replyId, result: 'rejected', reason });
  }

  private queueAck(ack: ReplyAck): void {
    this.cache.pending_acks = this.cache.pending_acks.filter(
      (a) => !(a.reply_id === ack.reply_id && a.result === ack.result && a.reason === ack.reason),
    );
    this.cache.pending_acks.push(ack);
    if (this.cache.pending_acks.length > 500) this.cache.pending_acks.splice(0, this.cache.pending_acks.length - 500);
    this.markDirty();
  }

  /** Turns a verified envelope into what the hook returns. Null if the payload does not fit the wait. */
  private resultFor(wait: Wait, env: ReplyEnvelope, deviceName: string): HookResult | null {
    const name = C.tidy(deviceName, C.CAPS.deviceName) || 'your phone';
    switch (env.action) {
      case 'release':
        return PASS;
      case 'reply': {
        if (wait.kind !== 'stop' || typeof env.payload.text !== 'string' || env.payload.text.trim() === '') return null;
        return { t: 'result', action: 'continue', text: C.agentText(name, env.payload.text) };
      }
      case 'permission_allow':
        return wait.kind === 'permission' ? { t: 'result', action: 'permission', behavior: 'allow' } : null;
      case 'permission_deny': {
        if (wait.kind !== 'permission') return null;
        const text = typeof env.payload.text === 'string' && env.payload.text.trim() !== '' ? env.payload.text : null;
        return {
          t: 'result',
          action: 'permission',
          behavior: 'deny',
          // Say plainly that this is the user's decision. Without that lead, an agent can read a
          // bare note as stray tool output and try the same action again (seen in an end-to-end run).
          message: text
            ? `${DENIED_LEAD} ${C.agentText(name, text)}`
            : `Denied by the user on ${name} (signed on the user's paired device and verified on this computer). Do not retry it.`,
        };
      }
      case 'question_answer': {
        if (wait.kind !== 'question' || !isPlainObject(env.payload.answers)) return null;
        const answers = mapAnswers(wait.detail.questions ?? [], wait.originalQuestions ?? [], env.payload.answers);
        return answers ? { t: 'result', action: 'answers', answers } : null;
      }
      default:
        return null;
    }
  }

  // -------------------------------------------------------------------------
  // Cloud sync
  // -------------------------------------------------------------------------

  /**
   * The attention fields of a session this program's own hooks track: Amberlight's record when it lists
   * the session, else this program's own (readstate.ts). Always includes unread_since (null when read),
   * which is how the cloud knows this PC reports read state.
   */
  private attentionOf(s: SessionRecord, status: SessionStatus): Partial<SessionSnapshot> {
    const v = this.read.hookedView(s);
    const idle = status === 'IDLE';
    const finished = idle ? v.finishedAt : null;
    return {
      unread_since: idle && v.unread && finished !== null ? finished : null,
      ...(finished !== null ? { finished_at: finished } : {}),
      ...(idle && v.failed ? { failed: true } : {}),
      ...(finished !== null && v.ran !== null ? { ran_seconds: v.ran } : {}),
      ...(idle && finished === null && v.ready ? { ready: true } : {}),
    };
  }

  /** `only`: just these sessions and their waits, nothing seen through Amberlight (see collectStarts). */
  buildSyncRequest(away: boolean, only?: ReadonlySet<string>): PcSyncRequest {
    const now = this.nowSec();
    const sessions: SessionSnapshot[] = [];
    /** Waits made up for sessions whose own wait is gone (see below). */
    const madeUp: WaitSnapshot[] = [];
    const withWait = new Set<string>();
    for (const w of this.waits.values()) withWait.add(w.session_id);
    // A session whose standing listener is alive is reachable: its wait is the listener's (never a made-up desk-only one).
    const standing = [...this.listenerWaits().values()];
    for (const w of standing) withWait.add(w.session_id);
    const seenNow = new Map((this.amberlight?.entries() ?? []).map((e) => [`${e.adapter}:${e.session_id}`, e]));
    const trusted = this.canBeAnswered();
    const answerable = new Set(standing.map((w) => w.session_id));
    for (const w of this.waits.values()) if (w.answerable && w.respond) answerable.add(w.session_id);
    for (const s of this.sessions.values()) {
      if (only && !only.has(s.session_id)) continue;
      let status = s.status;
      if (!withWait.has(s.session_id) && status !== 'WORKING') {
        // Nothing of ours is open for this session. A wait lives only in this program's memory, so
        // after a restart every open wait is gone while the session is still remembered as
        // needing the person. Where Amberlight lists the session, its label decides; otherwise a
        // session that needed the person still does, as a wait that has to be answered at the desk.
        const a = seenNow.get(s.key) ?? seenNow.get(`${s.adapter}:${s.session_id}`);
        if (a) {
          status = a.status;
          // The wait must name this session by the id uploaded for it, which is ours, not Amberlight's.
          const w = seenWait(a);
          if (w) madeUp.push({ ...w, session_id: s.session_id });
        } else if (this.restoredNeeds.has(s.key) && now - s.updated_at <= REMEMBERED_NEED_SECONDS) {
          const w = C.cleanWait({
            wait_event_id: stableUuid(`restart-wait|${s.session_id}|${s.updated_at}`),
            session_id: s.session_id,
            kind: 'stop',
            answerable: false,
            assistant_excerpt: '',
            detail: {},
            redactions: [],
            incomplete: false,
            opened_at: s.updated_at,
          });
          if (w) madeUp.push(w);
        }
      }
      if (status === 'DONE' && now - s.updated_at > DONE_VISIBLE_SECONDS) continue;
      const tool = this.toolId(s);
      const noReply = hookedNoReply({
        adapter: s.adapter,
        status,
        answerable: answerable.has(s.session_id),
        trusted,
        listened: s.listened === true || (tool !== null && this.files.everRegistered(tool)),
        ...(s.stop_mode ? { stopMode: s.stop_mode } : {}),
        notWaiting: s.not_waiting === true || (s.adapter === 'antigravity' && this.delivering.has(s.key)),
        quietSeconds: now - s.updated_at,
      });
      // Held back while its listener may still be starting; say it once that time is up.
      if (!noReply && !answerable.has(s.session_id) && !this.listenerGrace && !this.stopped) {
        this.listenerGrace = setTimeout(() => {
          this.listenerGrace = null;
          this.syncSoon(0);
        }, (LISTENER_START_SECONDS + 1) * 1000);
        this.listenerGrace.unref();
      }
      const snap: SessionSnapshot = {
        ...(noReply ? { no_reply: noReply } : {}),
        session_id: s.session_id,
        adapter: s.adapter,
        project_slug: s.project_slug,
        title: s.title,
        status,
        ...(s.current_task ? { current_task: s.current_task } : {}),
        last_event_seq: s.last_event_seq,
        updated_at: s.updated_at,
        ...this.attentionOf(s, status),
        ...(status !== 'DONE' && s.device_start && this.starts.canEnd(s.key) ? { can_end: true } : {}),
      };
      const cleaned = C.cleanSession(snap);
      if (cleaned) sessions.push(cleaned);
      else this.log.warn('session_snapshot_invalid', { session_id: s.session_id });
    }
    // Waits are not cleaned a second time here: makeWait already put every text through core's
    // validator, and a reply is verified against the digest of exactly these bytes, so what is
    // uploaded must be what is held.
    const standingSessions = new Set(standing.map((w) => w.session_id));
    const waits: WaitSnapshot[] = [...this.waits.values()]
      // The recorded stop of a session with a listener is shown through the listener's wait instead.
      .filter((w) => !(w.kind === 'stop' && !w.respond && standingSessions.has(w.session_id)))
      .concat(standing)
      .map((w) => ({
      wait_event_id: w.wait_event_id,
      session_id: w.session_id,
      kind: w.kind,
      answerable: w.answerable && (!!w.respond || !!w.listener),
      assistant_excerpt: w.excerpt,
      detail: w.detail,
      redactions: w.redactions,
      incomplete: w.incomplete,
      opened_at: w.opened_at,
    }));
    // A made-up wait goes up only with its session: the server refuses a wait whose session is missing.
    const uploaded = new Set(sessions.map((x) => x.session_id));
    for (const w of madeUp) if (uploaded.has(w.session_id) && waits.length < MAX_SYNC_WAITS) waits.push(w);
    // Sessions seen through Amberlight come after everything DashLamp tracks itself, newest first,
    // and only into the room the server's limits leave. Their waits are never answerable.
    if (!only) this.seenDirty = false;
    for (const e of only ? [] : this.seenOnly()) {
      if (sessions.length >= MAX_SYNC_SESSIONS) break;
      const snap = seenSnapshot(e, this.read.amberView(e).unread);
      if (!snap) {
        this.log.warn('session_snapshot_invalid', { session_id: e.session_id });
        continue;
      }
      const wait = seenWait(e);
      if (hasWait(e) && !wait) {
        this.log.warn('wait_invalid', { session_id: e.session_id, kind: 'stop' });
        continue;
      }
      if (wait && waits.length >= MAX_SYNC_WAITS) continue;
      const claude = e.adapter === 'claude-code';
      const noReply = seenNoReply({
        adapter: e.adapter,
        status: e.status,
        hookedBefore: this.cache.forgotten.includes(`${e.adapter}:${e.session_id}`) || (claude && this.files.everRegistered(e.session_id)),
        listenerAlive: claude && this.files.read(e.session_id) !== null,
        quietSeconds: now - e.updated_at,
      });
      sessions.push({ ...snap, no_reply: noReply });
      if (wait) waits.push(wait);
    }
    return {
      away,
      sessions,
      waits: only ? waits.filter((w) => only.has(w.session_id)) : waits,
      acks: [...this.cache.pending_acks],
      ...(this.cache.pending_start_acks.length > 0 ? { start_acks: [...this.cache.pending_start_acks] } : {}),
      ...(this.cache.pending_ask_acks.length > 0 ? { ask_acks: [...this.cache.pending_ask_acks] } : {}),
      have_event_seq: this.cache.have_event_seq,
    };
  }

  /** Gathers changes for a moment, then syncs. Only while away; honours the failure backoff. */
  syncSoon(delayMs = this.syncDebounceMs): void {
    if (this.stopped || !this.sharing() || this.syncTimer) return;
    const wait = Math.max(delayMs, this.syncBackoffUntil - this.clock());
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      if (!this.sharing()) return;
      void this.enqueueSync();
    }, wait);
  }

  /** `dashlamp sync`: sync now, at the desk too. */
  syncNow(): Promise<SyncOutcome> {
    return this.enqueueSync(undefined, true);
  }

  private enqueueSync(body?: PcSyncRequest, force = false): Promise<SyncOutcome> {
    const run = (): Promise<SyncOutcome> => {
      if (this.stopped && !force) return Promise.resolve({ ok: false, error: 'stopped' });
      if (!body && !this.sharing() && !force) return Promise.resolve({ ok: false, error: 'at_desk' });
      return this.doSync(body ?? this.buildSyncRequest(this.awayNow));
    };
    const p = this.syncChain.then(run, run);
    this.syncChain = p;
    return p;
  }

  private async doSync(body: PcSyncRequest): Promise<SyncOutcome> {
    const creds = loadCredentials(this.home);
    if (!creds) return { ok: false, error: 'not_paired' };
    this.lastSyncAttemptAt = this.clock();
    let raw: RawSyncResponse;
    try {
      raw = await this.cloud.sync(creds.server_url, creds.token, body, this.seenMark);
    } catch (e) {
      const quick = this.noteSyncFailure(e);
      if (quick !== null) {
        if (this.syncTimer) clearTimeout(this.syncTimer);
        this.syncTimer = null;
        this.syncSoon(quick);
      }
      return { ok: false, error: errorCode(e) };
    }
    this.syncFailures = 0;
    this.syncBackoffUntil = 0;
    this.lastSyncError = null;

    const sent = new Set(body.acks.map((a) => `${a.reply_id}|${a.result}|${a.reason ?? ''}`));
    this.cache.pending_acks = this.cache.pending_acks.filter((a) => !sent.has(`${a.reply_id}|${a.result}|${a.reason ?? ''}`));
    const sentStarts = new Set((body.start_acks ?? []).map((a) => a.request_id));
    this.cache.pending_start_acks = this.cache.pending_start_acks.filter((a) => !sentStarts.has(a.request_id));
    const sentAsks = new Set((body.ask_acks ?? []).map((a) => a.request_id));
    this.cache.pending_ask_acks = this.cache.pending_ask_acks.filter((a) => !sentAsks.has(a.request_id));
    this.cache.last_sync_at = this.nowSec();
    if (raw.server_time !== null) this.cache.server_skew_seconds = raw.server_time - this.nowSec();
    if (raw.pc_device_id !== null && raw.pc_device_id !== creds.pc_device_id) {
      this.log.warn('server_pc_id_mismatch');
    }
    if (raw.mark_key !== null) this.markKey = raw.mark_key;
    this.watcher.noteSynced(raw.mark);
    this.noteLooking(raw.looking_for_seconds);
    await this.applySyncResponse(raw);
    this.shareChangedLists(new Set(body.sessions.map((s) => s.session_id)));
    this.publishFolders();
    this.markDirty();
    this.log.info('synced', {
      sessions: body.sessions.length,
      waits: body.waits.length,
      acks: body.acks.length,
      replies: raw.replies.length,
    });
    return { ok: true, replies: raw.replies.length, mark: raw.mark };
  }

  /** Records a failed call to the server. Returns how soon to try again if someone is looking, else null. */
  private noteSyncFailure(e: unknown): number | null {
    this.syncFailures++;
    const quick = this.quickRetry(this.syncFailures);
    const looking = this.clock() < this.lookingUntil;
    const slow = Math.max(1, this.syncFailures - (looking ? QUICK_RETRY_MS.length : 0));
    this.syncBackoffUntil = this.clock() + (quick ?? Math.min(2000 * 2 ** Math.min(slow, 8), 300_000));
    this.lastSyncError = errorCode(e);
    if (this.syncFailures === 1 || this.syncFailures % 10 === 0) {
      this.log.warn('sync_failed', { code: this.lastSyncError, failures: this.syncFailures });
    }
    return quick;
  }

  private async applyPhones(raw: Pick<RawSyncResponse, 'phones' | 'phones_present'>): Promise<void> {
    if (!raw.phones_present) return;
    const phones = raw.phones.map(readPhone).filter((p): p is PhoneDevicePublic => p !== null).slice(0, MAX_PHONES);
    this.cache.phones = phones;
    const revoked = this.trust.applyServerList(phones, this.nowSec());
    for (const id of revoked) this.log.warn('phone_revoked', { device_id: id });
    for (const p of phones) if (p.lock) await this.trust.applyLock(p.device_id, p.lock);
    void this.askAboutNewPhones();
  }

  /** The sessions that were started from a device. They are always listed to the person's devices. */
  private deviceStarted(): Set<string> {
    return new Set([...this.sessions.values()].filter((s) => s.device_start).map((s) => s.session_id));
  }

  /** What about the device-started sessions would be listed now, to notice a change while at the desk. */
  private deviceListing(): string {
    const ids = this.deviceStarted();
    if (ids.size === 0) return '';
    const r = this.buildSyncRequest(false, ids);
    return JSON.stringify([r.sessions.map((s) => [s.session_id, s.status, s.title, s.current_task, s.updated_at, s.can_end]), r.waits.map((w) => w.wait_event_id)]);
  }

  /** The device listing last sent by collectStarts. */
  private deviceListed = '';

  /**
   * "Nothing is shared while I am at the desk" is about the desk. A session a trusted device asks
   * for is still collected and answered, and the list of offered folders still sent, by a call that
   * carries nothing else about the desk: the answers to earlier requests, and the sessions that
   * were themselves started from a device. Returns the change counter.
   */
  private collectStarts(): Promise<number | null> {
    const run = async (): Promise<number | null> => {
      const creds = loadCredentials(this.home);
      if (!creds || this.stopped) return null;
      this.lastSyncAttemptAt = this.clock();
      const acks = [...this.cache.pending_start_acks];
      const askAcks = [...this.cache.pending_ask_acks];
      const ids = this.deviceStarted();
      const listing = this.deviceListing();
      const built = ids.size > 0 ? this.buildSyncRequest(false, ids) : null;
      const listed = built && built.sessions.length > 0 ? { sessions: built.sessions, waits: built.waits, acks: built.acks } : undefined;
      try {
        const raw = await this.cloud.starts(creds.server_url, creds.token, acks, this.seenMark, listed, askAcks);
        this.syncFailures = 0;
        this.syncBackoffUntil = 0;
        this.lastSyncError = null;
        const sent = new Set(acks.map((a) => a.request_id));
        this.cache.pending_start_acks = this.cache.pending_start_acks.filter((a) => !sent.has(a.request_id));
        const askSent = new Set(askAcks.map((a) => a.request_id));
        this.cache.pending_ask_acks = this.cache.pending_ask_acks.filter((a) => !askSent.has(a.request_id));
        if (raw.mark_key !== null) this.markKey = raw.mark_key;
        this.watcher.noteSynced(raw.mark);
        this.noteLooking(raw.looking_for_seconds);
        // Phones first: a device that has just been removed must not start anything.
        await this.applyPhones(raw);
        this.answerStarts(raw);
        this.answerAsks(raw);
        this.publishFolders();
        this.deviceListed = listing;
        if (listed) {
          const sent = new Set(listed.acks.map((a) => `${a.reply_id}|${a.result}|${a.reason ?? ''}`));
          this.cache.pending_acks = this.cache.pending_acks.filter((a) => !sent.has(`${a.reply_id}|${a.result}|${a.reason ?? ''}`));
          await this.applyRequests(raw, creds.pc_device_id);
          this.shareChangedLists(new Set(listed.sessions.map((s) => s.session_id)));
        }
        this.markDirty();
        return raw.mark;
      } catch (e) {
        this.noteSyncFailure(e);
        return null;
      }
    };
    const p = this.syncChain.then(run, run);
    this.syncChain = p;
    return p;
  }

  private async applySyncResponse(raw: RawSyncResponse): Promise<void> {
    await this.applyPhones(raw);
    if (raw.events.length > MAX_EVENTS_PER_SYNC) this.log.warn('sync_events_over_cap', { events: raw.events.length });
    const events = raw.events
      .slice(0, MAX_EVENTS_PER_SYNC)
      .map(readEvent)
      .filter((e): e is DecisionEvent => e !== null);
    if (events.length > 0) {
      const bySeq = new Map(this.cache.events.map((e) => [e.event_seq, e]));
      for (const e of events) bySeq.set(e.event_seq, e);
      this.cache.events = [...bySeq.values()].sort((a, b) => a.event_seq - b.event_seq).slice(-MAX_EVENTS);
      this.cache.have_event_seq = Math.max(this.cache.have_event_seq, ...events.map((e) => e.event_seq));
    }
    if (raw.rules_present) {
      const read = raw.rules.map(readRule).filter((r): r is StandingRule => r !== null);
      this.cache.rules = capRulesPerScope(read).slice(0, MAX_RULES);
      if (this.cache.rules.length < raw.rules.length) {
        this.log.warn('sync_rules_refused', { sent: raw.rules.length, kept: this.cache.rules.length });
      }
    }
    if (raw.replies.length > 0) {
      this.listenActivityAt = this.clock();
      await this.processReplies(raw.replies);
    }
    this.applyReadMarks(raw);
    this.answerConversations(raw);
    this.answerFileRequests(raw);
    this.answerStarts(raw);
    this.takeDrops(raw);
    this.answerAsks(raw);
  }

  /** Files a device is adding. Taken in the background, one send at a time. */
  private takeDrops(raw: Pick<RawSyncResponse, 'drop_requests'>): void {
    const requests = raw.drop_requests ?? [];
    const creds = loadCredentials(this.home);
    if (requests.length === 0 || !creds) return;
    this.listenActivityAt = this.clock();
    const { server_url, token } = creds;
    void this.drops
      .handle(requests, {
        get: (id) => this.retrying(() => this.cloud.getDrop(server_url, token, id)),
        chunk: (id, file, part) => this.retrying(() => this.cloud.getDropChunk(server_url, token, id, file, part)),
        done: (id, answer) => this.retrying(() => this.cloud.finishDrop(server_url, token, id, answer)),
      })
      .then(() => {
        this.flushCache();
        if (this.sharing()) this.syncSoon(0);
      });
  }

  /** What came back about the device-started sessions while nothing else is shared. */
  private async applyRequests(raw: RawStartsResponse, pcDeviceId: string): Promise<void> {
    if (raw.replies.length > 0) {
      this.listenActivityAt = this.clock();
      await this.processReplies(raw.replies);
    }
    const about = { ...raw, pc_device_id: pcDeviceId } as unknown as RawSyncResponse;
    this.answerConversations(about);
    this.answerFileRequests(about);
    this.takeDrops(raw);
  }

  // -------------------------------------------------------------------------
  // Sessions started from a device (starts.ts), and the folders offered for it (folders.ts)
  // -------------------------------------------------------------------------

  private answerStarts(raw: Pick<RawSyncResponse, 'start_requests'>): void {
    const requests = raw.start_requests ?? [];
    if (requests.length === 0) return;
    this.listenActivityAt = this.clock();
    void this.starts.handle(requests);
  }

  private answerAsks(raw: Pick<RawSyncResponse, 'ask_requests'>): void {
    const requests = raw.ask_requests ?? [];
    if (requests.length === 0) return;
    this.listenActivityAt = this.clock();
    void this.asks.handle(requests);
  }

  /** Ends a device-started session: only the process this PC launched for it (starts.ts). */
  private async endSession(sessionId: string): Promise<EndResult> {
    const s = [...this.sessions.values()].find((x) => x.session_id === sessionId);
    if (!s?.device_start || s.status === 'DONE') return 'not_ours';
    const result = await this.starts.end(s.key);
    if (result === 'ended') {
      this.setStatus(s, 'DONE');
      this.flushCache();
      if (this.sharing()) this.syncSoon(0);
    }
    return result;
  }

  private foldersSeen = '';
  private foldersOffered = false;
  private publishing: Promise<void> = Promise.resolve();

  /** `dashlamp folders` writes a file; a change to it is sent within a tick. */
  private lookAtStarts(): void {
    let stamp = '';
    try {
      const st = fs.statSync(statePath(this.home, 'folders'));
      stamp = `${st.mtimeMs}|${st.size}`;
    } catch {
      /* no folders offered */
    }
    let changed = false;
    if (stamp !== this.foldersSeen) {
      changed = true;
      this.foldersSeen = stamp;
      this.foldersOffered = loadFolders(this.home).length > 0;
      if (this.isPaired() && this.sharing()) this.syncSoon(0);
    }
    if (this.isPaired() && !this.sharing() && this.clock() >= this.syncBackoffUntil) {
      // Without the counter (not yet given a key, or found broken) the PC asks now and then.
      const listing = this.deviceListing();
      const overdue = (this.foldersOffered || listing !== '') && !this.watcher.running && this.clock() - this.lastSyncAttemptAt >= SETUP_SYNC_SECONDS * 1000;
      const moved = listing !== this.deviceListed;
      if (moved) this.deviceListed = listing; // one call per change; the next looks cover a failure
      if (changed || moved || overdue || this.cache.pending_start_acks.length > 0 || this.cache.pending_ask_acks.length > 0 || (listing !== '' && this.cache.pending_acks.length > 0)) void this.collectStarts();
    }
    for (const key of this.starts.endedSilently()) {
      const s = this.sessions.get(key);
      if (s && s.status !== 'DONE') this.setStatus(s, 'DONE');
    }
  }

  /** Sends the sealed list of offered folders when it, or who may read it, has changed. */
  private publishFolders(): void {
    const run = async (): Promise<void> => {
      const creds = loadCredentials(this.home);
      if (!creds || this.stopped) return;
      await this.publishKeys(creds);
      try {
        const p = await folderPublication(this.home, this.cache.phones, this.trust, creds.pc_device_id);
        if (p.fingerprint === this.cache.folders_published) return;
        const sealed = await p.seal();
        await this.retrying(() => this.cloud.uploadFolders(creds.server_url, creds.token, sealed));
        this.cache.folders_published = p.fingerprint;
        this.markDirty();
        this.log.info('folder_list_sent', { shared: p.fingerprint !== '' });
      } catch (e) {
        this.log.warn('folder_list_failed', { code: errorCode(e) });
      }
    };
    this.publishing = this.publishing.then(run, run);
  }

  /** Sends the public halves of this PC's keys, once per pairing. */
  private async publishKeys(creds: Credentials): Promise<void> {
    try {
      const keys = await this.keys();
      const published = keys ? `${creds.pc_device_id}|${keys.code}` : '';
      if (!keys || this.cache.keys_published === published) return;
      await this.retrying(() => this.cloud.uploadKeys(creds.server_url, creds.token, keys.public));
      this.cache.keys_published = published;
      this.markDirty();
      this.log.info('pc_keys_sent');
    } catch (e) {
      this.log.warn('pc_keys_failed', { code: errorCode(e) });
    }
  }

  // -------------------------------------------------------------------------
  // Files a session made (made-files.ts, made-share.ts)
  // -------------------------------------------------------------------------

  /**
   * A turn ended: note the files it created or changed in the session's folder. Runs after the hook
   * has been answered, so it never holds the agent up.
   */
  private lookForMadeFiles(s: SessionRecord): void {
    const since = s.turn_since;
    const now = this.clock();
    s.turn_since = now;
    if (since === undefined || !s.folder || !this.config.share_conversation) return;
    const folder = s.folder;
    const transcript = s.transcript_path;
    const run = async (): Promise<void> => {
      try {
        const written = transcript ? await writtenPaths(transcript, since) : [];
        const r = await findMadeFiles({ folder, sinceMs: since, written });
        if (r.truncated) this.log.warn('made_files_folder_too_large', { session_id: s.session_id });
        if (r.files.length === 0 || this.stopped) return;
        const next = addTurn(s.made ?? [], r.files, Math.floor(now / 1000), () => C.newId(), (name) => C.clean(name, C.MADE_NAME_CHARS).text || 'file');
        s.made = next.files;
        s.made_more = (s.made_more ?? 0) + next.dropped;
        s.made_unsent = true;
        this.log.info('made_files', { session_id: s.session_id, files: r.files.length });
        this.markDirty();
        if (this.sharing()) this.syncSoon(0);
      } catch (e) {
        this.log.warn('made_files_failed', { session_id: s.session_id, code: errorCode(e) });
      }
    };
    this.scanChain = this.scanChain.then(run, run);
  }

  private shareInput(session: SessionRecord, pcDeviceId: string): ShareInput {
    return { session, phones: this.cache.phones, trust: this.trust, pcDeviceId, log: this.log };
  }

  /** Sends a session's list, if it has one. Never throws: a list that did not go is tried again after the next sync. */
  private async shareList(s: SessionRecord): Promise<void> {
    const creds = loadCredentials(this.home);
    if (!creds || !this.config.share_conversation) return;
    try {
      const unsent = s.made;
      const keys = await this.keys();
      await sendMadeList({ ...this.shareInput(s, creds.pc_device_id), ...(keys ? { sign: keys.sign } : {}), upload: (list) => this.retrying(() => this.cloud.uploadMadeList(creds.server_url, creds.token, list)) });
      if (s.made === unsent) s.made_unsent = false;
      this.markDirty();
    } catch (e) {
      this.log.warn('made_list_failed', { session_id: s.session_id, code: errorCode(e) });
    }
  }

  /** After a sync that listed them (so the server knows the sessions), the lists that changed go up. */
  private shareChangedLists(sessionIds: ReadonlySet<string>): void {
    for (const s of this.sessions.values()) {
      if (!s.made_unsent || !sessionIds.has(s.session_id)) continue;
      const run = async (): Promise<void> => {
        if (s.made_unsent && !this.stopped) await this.shareList(s);
      };
      this.shareChain = this.shareChain.then(run, run);
    }
  }

  /** A device asked for a file by its id. Sent in the background, one at a time. */
  private answerFileRequests(raw: RawSyncResponse): void {
    const requests = (raw.file_requests ?? [])
      .slice(0, C.MAX_FILE_REQUESTS_PER_SYNC)
      .map(readFileRequest)
      .filter((r): r is NonNullable<ReturnType<typeof readFileRequest>> => r !== null);
    const creds = loadCredentials(this.home);
    if (!creds) return;
    for (const request of requests) {
      const key = `${request.session_id}|${request.file_id}`;
      if (this.sendingFiles.has(key)) continue;
      this.sendingFiles.add(key);
      const run = async (): Promise<void> => {
        try {
          if (this.stopped) return;
          await this.scanChain;
          const session = [...this.sessions.values()].find((s) => s.session_id === request.session_id);
          const post = (body: Parameters<CloudClient['uploadFileChunk']>[2]) => this.retrying(() => this.cloud.uploadFileChunk(creds.server_url, creds.token, body));
          const outcome =
            session && this.config.share_conversation
              ? await sendFile({ ...this.shareInput(session, creds.pc_device_id), fileId: request.file_id, upload: (chunk) => post({ chunk }) })
              : 'unavailable';
          if (outcome !== 'sent') this.log.info('file_not_sent', { session_id: request.session_id, reason: outcome });
          if (outcome === 'unavailable') await post({ unavailable: { session_id: request.session_id, file_id: request.file_id } });
        } catch (e) {
          this.log.warn('file_send_failed', { session_id: request.session_id, code: errorCode(e) });
        } finally {
          this.sendingFiles.delete(key);
        }
      };
      this.shareChain = this.shareChain.then(run, run);
    }
  }

  /**
   * Read and unread requests from a phone (core ReadMark): plain data, never signed. Each is applied only
   * to a session and finish this PC has, changes only the unread mark, is rate-limited and logged
   * (readstate.ts). A change is uploaded promptly, so the phone sees the result.
   */
  private applyReadMarks(raw: RawSyncResponse): void {
    let changed = false;
    for (const m of raw.read_marks.slice(0, C.MAX_READ_MARKS_PER_SYNC).map(readMark)) {
      if (m && this.read.apply(m) === 'applied') changed = true;
    }
    this.cache.applied_marks = this.read.appliedIds();
    if (changed) {
      this.markDirty();
      this.seenDirty = true;
      if (this.sharing()) this.syncSoon(0);
    }
  }

  /**
   * A device asked to read a session's conversation. Answered in the background, one at a time, so
   * it never holds up a hook or the reply path; every error is caught and logged as a code. A
   * request that is still listed on a later sync is tried again until it has been answered.
   */
  private answerConversations(raw: RawSyncResponse): void {
    const requests = raw.conversation_requests
      .map(readRequest)
      .filter((r): r is NonNullable<ReturnType<typeof readRequest>> => r !== null)
      .slice(0, 10);
    if (requests.length === 0) return;
    const keyOf = (r: (typeof requests)[number]) => `${r.session_id}|${r.seq ?? r.requested_at}`;
    if (this.answeringConversations) {
      if (requests.some((r) => !this.conversationBatch.has(keyOf(r)) && !this.answeredConversations.has(keyOf(r)))) this.conversationMissed = true;
      return;
    }
    const creds = loadCredentials(this.home);
    if (!creds) return;
    const pcDeviceId = raw.pc_device_id ?? creds.pc_device_id;
    this.answeringConversations = true;
    this.conversationBatch = new Set(requests.map(keyOf));
    void (async () => {
      try {
        for (const request of requests) {
          const key = keyOf(request);
          if (this.answeredConversations.has(key) || this.stopped) continue;
          try {
            const keys = await this.keys();
            const outcome = await answerRequest({
              ...(keys ? { sign: keys.sign } : {}),
              request,
              session: [...this.sessions.values()].find((s) => s.session_id === request.session_id) ?? this.seenSessionRecord(request.session_id),
              share: this.config.share_conversation,
              phones: this.cache.phones,
              trust: this.trust,
              pcDeviceId,
              upload: async (page) => {
                // The list of made files goes first, so it is there when the device sees the page.
                await this.scanChain;
                const made = [...this.sessions.values()].find((s) => s.session_id === page.session_id);
                if (made) await this.shareList(made);
                await this.retrying(() => this.cloud.uploadConversation(creds.server_url, creds.token, page));
              },
              decline: (sessionId, answers) => this.retrying(() => this.cloud.declineConversation(creds.server_url, creds.token, sessionId, answers)),
              log: this.log,
              logSkips: !this.reportedConversations.has(key),
            });
            if (outcome !== 'skipped') {
              this.answeredConversations.add(key);
              if (this.answeredConversations.size > 200) this.answeredConversations.delete(this.answeredConversations.values().next().value as string);
            } else {
              this.reportedConversations.add(key);
              if (this.reportedConversations.size > 200) this.reportedConversations.delete(this.reportedConversations.values().next().value as string);
            }
          } catch (e) {
            this.log.warn('conversation_failed', { session_id: request.session_id, code: errorCode(e) });
          }
        }
      } finally {
        this.answeringConversations = false;
        // One came in while these were being answered: ask for it now, not at the next timer.
        if (this.conversationMissed) {
          this.conversationMissed = false;
          this.syncSoon(0);
        }
      }
    })();
  }

  // -------------------------------------------------------------------------
  // Commands (CLI)
  // -------------------------------------------------------------------------

  async handleCommand(cmd: CompanionCommand): Promise<CommandResponse> {
    const ok = (data: Record<string, unknown> = {}): CommandResponse => ({ t: 'cmd_result', ok: true, ...data });
    const fail = (message: string): CommandResponse => ({ t: 'cmd_result', ok: false, message });
    switch (cmd.cmd) {
      case 'status':
        return ok(this.status());
      case 'away':
        this.setAway(cmd.on === true);
        return ok({ away: this.awayNow });
      case 'phones':
        return ok({ phones: await this.phoneList() });
      case 'trust': {
        if (typeof cmd.fingerprint !== 'string') return fail('Give the fingerprint shown on the phone.');
        let r = await this.trustByFingerprint(cmd.fingerprint);
        if (!r.ok && r.notFound && this.isPaired()) {
          await this.syncNow();
          r = await this.trustByFingerprint(cmd.fingerprint);
        }
        // A lock already on for it is held to from the start.
        if (r.ok) for (const p of this.cache.phones) if (p.lock) await this.trust.applyLock(p.device_id, p.lock);
        return r.ok ? ok({ phone: r.phone }) : fail(r.message);
      }
      case 'untrust': {
        if (typeof cmd.device_id !== 'string') return fail('Give the device id from `dashlamp phones`.');
        const removed = this.trust.untrust(cmd.device_id);
        if (removed) this.log.info('phone_untrusted', { device_id: cmd.device_id });
        return removed ? ok({ device_id: cmd.device_id }) : fail('No trusted phone has that device id.');
      }
      case 'sync': {
        const r = await this.syncNow();
        if (r.ok) return ok({ replies: r.replies ?? 0 });
        return fail(r.error === 'not_paired' ? 'Not paired yet. Run: dashlamp pair --server <url>' : `Sync failed (${r.error}).`);
      }
      case 'shutdown':
        setTimeout(() => void this.stop(), 50);
        return ok();
      default:
        return fail('Unknown command.');
    }
  }

  status(): Record<string, unknown> {
    const creds = loadCredentials(this.home);
    return {
      away: this.awayNow,
      away_reason: this.awayNow ? (this.manualAway ? 'manual' : 'idle') : null,
      paired: creds !== null,
      server_url: creds?.server_url ?? this.config.server_url,
      stop_strategy: this.config.stop_strategy,
      listening: this.listening,
      /** "counter": changes are noticed through the cached counter. "polling": the database is asked directly. */
      reply_path: this.replyPath,
      change_counter_problem: this.watchBroken,
      last_sync_at: this.cache.last_sync_at,
      last_sync_error: this.lastSyncError,
      server_skew_seconds: this.cache.server_skew_seconds,
      trusted_phones: this.trust.list().filter((p) => !p.revoked).length,
      conversations_shared: this.config.share_conversation,
      amberlight: this.seenSummary(),
      sessions: [
        ...[...this.sessions.values()].map((s) => ({
          session_id: s.session_id,
          adapter: s.adapter,
          project: s.project_slug,
          title: s.title,
          status: s.status,
        })),
        ...this.seenOnly().map((e) => ({
          session_id: e.session_id,
          adapter: e.adapter,
          project: e.project_slug,
          title: e.title,
          status: e.status,
          seen_by_amberlight: true,
        })),
      ],
      waits: [...this.waits.values()].map((w) => ({
        wait_event_id: w.wait_event_id,
        session_id: w.session_id,
        kind: w.kind,
        answerable: w.answerable && !!w.respond,
        opened_at: w.opened_at,
      })),
    };
  }

  private async phoneList(): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    const trusted = this.trust.list();
    for (const p of this.cache.phones) {
      const fp = await C.fingerprintOf(minimalJwk(p.public_key_jwk));
      const t = trusted.find((x) => x.device_id === p.device_id);
      out.push({
        device_id: p.device_id,
        name: C.oneLine(p.name, C.CAPS.deviceName),
        fingerprint: fp,
        server_fingerprint_matches: normalizeFingerprint(p.fingerprint) === normalizeFingerprint(fp),
        trusted: !!t && !t.revoked && normalizeFingerprint(t.fingerprint) === normalizeFingerprint(fp),
        revoked: p.revoked || t?.revoked === true,
        lock: t?.lock?.on === true,
      });
    }
    for (const t of trusted) {
      if (this.cache.phones.some((p) => p.device_id === t.device_id)) continue;
      out.push({
        device_id: t.device_id,
        name: C.oneLine(t.name, C.CAPS.deviceName),
        fingerprint: t.fingerprint,
        server_fingerprint_matches: null,
        trusted: !t.revoked,
        revoked: t.revoked === true,
      });
    }
    return out;
  }

  /**
   * Asks on this PC's screen about each device the server has handed over that is neither trusted
   * nor already asked about. One box at a time. A device the person answered about is not asked
   * about again in this run of the companion, and at most MAX_PHONE_QUESTIONS devices are asked
   * about per run, so a server (or someone in the account) adding devices cannot keep boxes coming. The code
   * shown is computed here from the key; what the server says the fingerprint is plays no part.
   */
  private async askAboutNewPhones(): Promise<void> {
    const ask = this.confirmPhone;
    if (!ask || this.askingAboutPhone) return;
    this.askingAboutPhone = true;
    try {
      for (;;) {
        const next = this.cache.phones.find((p) => !p.revoked && !this.trust.get(p.device_id) && this.mayAskAbout(p.device_id));
        if (!next || this.stopped) return;
        const before = this.askedPhones.get(next.device_id);
        const asked = { times: (before?.times ?? 0) + 1, at: this.clock(), answered: false };
        this.askedPhones.set(next.device_id, asked);
        let fp: string;
        try {
          fp = await C.fingerprintOf(minimalJwk(next.public_key_jwk));
        } catch {
          continue;
        }
        const name = C.oneLine(next.name, C.CAPS.deviceName) || 'Phone';
        this.log.info('phone_question_shown', { device_id: next.device_id });
        let answer: PhoneConfirmAnswer = 'unanswered';
        try {
          const pcCode = (await this.keys())?.code;
          answer = await ask({ name, fingerprint: fp, ...(pcCode ? { pcCode } : {}) });
        } catch {
          answer = 'unanswered';
        }
        asked.answered = answer !== 'unanswered';
        asked.at = this.clock();
        if (answer !== 'yes') {
          this.log.info(answer === 'no' ? 'phone_declined' : 'phone_question_unanswered', { device_id: next.device_id });
          continue;
        }
        // Trusted by the code that was on the screen: if the server swapped the key meanwhile, this finds nothing.
        const r = await this.trustByFingerprint(fp);
        if (r.ok) this.syncSoon(0);
        else this.log.warn('phone_trust_after_yes_failed', { device_id: next.device_id, why: r.message });
      }
    } finally {
      this.askingAboutPhone = false;
    }
  }

  /**
   * A device is asked about once if the person answers. A box nobody answered (they paired the
   * phone in another room) comes back after PHONE_QUESTION_RETRY_MS, three times at most.
   */
  private mayAskAbout(deviceId: string): boolean {
    const a = this.askedPhones.get(deviceId);
    if (!a) return this.askedPhones.size < MAX_PHONE_QUESTIONS;
    return !a.answered && a.times < 3 && this.clock() - a.at >= PHONE_QUESTION_RETRY_MS;
  }

  private async trustByFingerprint(
    input: string,
  ): Promise<{ ok: true; phone: Record<string, unknown> } | { ok: false; message: string; notFound?: boolean }> {
    const want = normalizeFingerprint(input);
    if (want.length !== 20) {
      return { ok: false, message: 'A fingerprint has 20 hex digits, like a1b2-c3d4-e5f6-0718-293a.' };
    }
    const matches: { p: PhoneDevicePublic; fp: string }[] = [];
    for (const p of this.cache.phones) {
      const fp = await C.fingerprintOf(minimalJwk(p.public_key_jwk));
      if (normalizeFingerprint(fp) === want) matches.push({ p, fp });
    }
    if (matches.length === 0) {
      return {
        ok: false,
        notFound: true,
        message:
          'No phone with that fingerprint is waiting. On the phone, open the web app and choose "Pair this device", then try again.',
      };
    }
    if (new Set(matches.map((m) => m.p.device_id)).size > 1) {
      return { ok: false, message: 'More than one device has that key. Revoke the extra ones in the web app first.' };
    }
    const { p, fp } = matches[0]!;
    if (p.revoked) return { ok: false, message: 'That phone was revoked in the web app. Pair it again first.' };
    // The name came from the server and is shown in terminals: one line only.
    const name = C.oneLine(p.name, C.CAPS.deviceName) || 'Phone';
    this.trust.trust({ device_id: p.device_id, name, jwk: minimalJwk(p.public_key_jwk), fingerprint: fp, trusted_at: this.nowSec() });
    this.log.info('phone_trusted', { device_id: p.device_id });
    // A newly trusted device can read the folder list from now on.
    this.publishFolders();
    return { ok: true, phone: { device_id: p.device_id, name, fingerprint: fp } };
  }

  // -------------------------------------------------------------------------
  // Persistence
  // -------------------------------------------------------------------------

  private markDirty(): void {
    if (this.persistTimer || this.stopped) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushCache();
    }, 200);
  }

  private flushCache(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = null;
    this.cache.sessions = [...this.sessions.values()];
    try {
      saveCache(this.home, this.cache);
    } catch (e) {
      this.log.error('cache_write_failed', { code: errorCode(e) });
    }
  }

  /** Test helper. */
  openWaits(): { wait_event_id: string; session_id: string; kind: WaitKind; answerable: boolean }[] {
    return [...this.waits.values()].map((w) => ({
      wait_event_id: w.wait_event_id,
      session_id: w.session_id,
      kind: w.kind,
      answerable: w.answerable && !!w.respond,
    }));
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function uniq(a: string[]): string[] {
  return [...new Set(a)];
}

export function normalizeFingerprint(s: string): string {
  return s.toLowerCase().replace(/[^0-9a-f]/g, '');
}

function extractReplyId(raw: unknown): string | null {
  if (!isPlainObject(raw) || !isPlainObject(raw.envelope)) return null;
  const id = raw.envelope.reply_id;
  return typeof id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : null;
}

/**
 * The phone answers with the question and option text it was shown (scrubbed and capped). The
 * tool needs its own original text back, so map by position. Unknown questions are dropped; an
 * answer that matches no option is passed through (the tool's "Other" free-text answer).
 */
function mapAnswers(
  shown: QuestionSpec[],
  original: QuestionSpec[],
  answers: Record<string, unknown>,
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [shownQuestion, value] of Object.entries(answers)) {
    if (typeof value !== 'string') return null;
    const i = shown.findIndex((q) => q.question === shownQuestion);
    if (i === -1) continue;
    const sq = shown[i]!;
    const oq = original[i];
    if (!oq) continue;
    const mapLabel = (label: string): string => {
      const j = sq.options.findIndex((o) => o.label === label);
      return j !== -1 && oq.options[j] ? oq.options[j]!.label : label;
    };
    const exact = sq.options.findIndex((o) => o.label === value);
    out[oq.question] =
      exact !== -1 || !oq.multiSelect ? mapLabel(value) : value.split(',').map((x) => mapLabel(x.trim())).join(',');
  }
  return Object.keys(out).length > 0 ? out : null;
}

function capped(v: unknown, cap: number): string | null {
  return typeof v === 'string' ? C.tidy(v, cap) : null;
}

/**
 * Text the server stores under a length cap: a string no longer than the cap, tidied; null for
 * anything else, so an oversize body from the server is refused rather than shortened.
 */
function within(v: unknown, cap: number): string | null {
  return typeof v === 'string' && v.length <= cap ? C.tidy(v, cap) : null;
}

/**
 * The server's rule limit, enforced again here: only enabled rules, and at most
 * MAX_ENABLED_RULES_PER_SCOPE per scope (global, or one project), highest priority first, ties
 * by rule_id. So a server cannot hand a session more rules than the user could have written.
 */
function capRulesPerScope(rules: StandingRule[]): StandingRule[] {
  const sorted = rules
    .filter((r) => r.enabled)
    .sort((a, b) => b.priority - a.priority || (a.rule_id < b.rule_id ? -1 : a.rule_id > b.rule_id ? 1 : 0));
  const perScope = new Map<string | null, number>();
  const seen = new Set<string>();
  const kept: StandingRule[] = [];
  for (const r of sorted) {
    const n = perScope.get(r.project_slug) ?? 0;
    if (n >= C.MAX_ENABLED_RULES_PER_SCOPE || seen.has(r.rule_id)) continue;
    perScope.set(r.project_slug, n + 1);
    seen.add(r.rule_id);
    kept.push(r);
  }
  return kept;
}

/** A read mark from the server, checked for shape: ids, a known action, a whole finish time. Nothing else is kept. */
function readMark(v: unknown): ReadMark | null {
  if (!isPlainObject(v)) return null;
  const { mark_id, session_id, action, finished_at } = v;
  if (!C.isUuid(mark_id) || !C.isUuid(session_id) || (action !== 'read' && action !== 'unread')) return null;
  if (typeof finished_at !== 'number' || !Number.isSafeInteger(finished_at) || finished_at < 0) return null;
  return { mark_id, session_id, action, finished_at };
}

function readEvent(v: unknown): DecisionEvent | null {
  if (!isPlainObject(v)) return null;
  const types = ['APPROVED', 'SUPERSEDED', 'KILLED'];
  if (!Number.isSafeInteger(v.event_seq) || (v.event_seq as number) < 1) return null;
  if (typeof v.decision_id !== 'string' || v.decision_id.length > 64) return null;
  if (!(v.project_slug === null || (typeof v.project_slug === 'string' && v.project_slug.length <= 100))) return null;
  if (!types.includes(v.event_type as string)) return null;
  const summary = within(v.summary, C.CAPS.decisionSummary);
  if (summary === null) return null;
  const replaced = within(v.replaced_by_summary, C.CAPS.decisionSummary);
  if (v.replaced_by_summary !== undefined && v.replaced_by_summary !== null && replaced === null) return null;
  return {
    event_seq: v.event_seq as number,
    decision_id: v.decision_id,
    project_slug: v.project_slug as string | null,
    event_type: v.event_type as DecisionEvent['event_type'],
    summary,
    ...(replaced !== null ? { replaced_by_summary: replaced } : {}),
    created_at: typeof v.created_at === 'number' && Number.isFinite(v.created_at) ? v.created_at : 0,
  };
}

function readRule(v: unknown): StandingRule | null {
  if (!isPlainObject(v)) return null;
  if (typeof v.rule_id !== 'string' || v.rule_id.length > 64) return null;
  if (!(v.project_slug === null || (typeof v.project_slug === 'string' && v.project_slug.length <= 100))) return null;
  const body = within(v.body, C.CAPS.ruleBody);
  if (body === null) return null;
  return {
    rule_id: v.rule_id,
    project_slug: v.project_slug as string | null,
    body,
    priority: typeof v.priority === 'number' && Number.isFinite(v.priority) ? v.priority : 0,
    enabled: v.enabled === true,
  };
}

/** The PC's mark on a high-risk tool call, as part of what the device is shown and signs for. */
function riskMark(tool: string | undefined, input: unknown): { risk?: string } {
  const risk = riskyTool(tool, input);
  return risk ? { risk } : {};
}

function readPhone(v: unknown): PhoneDevicePublic | null {
  if (!isPlainObject(v) || !C.isUuid(v.device_id)) return null;
  const jwk = C.parseJwk(v.public_key_jwk);
  if (!jwk) return null;
  return {
    device_id: v.device_id,
    name: (typeof v.name === 'string' ? C.oneLine(v.name, C.CAPS.deviceName) : '') || 'Phone',
    public_key_jwk: jwk,
    fingerprint: typeof v.fingerprint === 'string' ? v.fingerprint.slice(0, 64) : '',
    created_at: typeof v.created_at === 'number' ? v.created_at : 0,
    revoked: v.revoked === true,
    ...(readingKey(v.reading_key) ? { reading_key: readingKey(v.reading_key)! } : {}),
    ...(parseLockNotice(v.lock) ? { lock: parseLockNotice(v.lock)! } : {}),
  };
}

/** A device's reading key as the server lists it, checked for shape only. The PC verifies the signature where it seals. */
function readingKey(v: unknown): ReadingKeyPublic | null {
  if (!isPlainObject(v)) return null;
  const jwk = C.parseJwk(v.reading_key_jwk);
  if (!jwk || typeof v.issued_at !== 'number' || !Number.isFinite(v.issued_at)) return null;
  if (typeof v.signature !== 'string' || v.signature.length === 0 || v.signature.length > 200) return null;
  return { reading_key_jwk: jwk, issued_at: v.issued_at, signature: v.signature };
}
