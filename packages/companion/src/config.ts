import { isPlainObject, readJsonFile, writeJsonAtomic } from './fsutil.js';
import { statePath } from './paths.js';

export type StopStrategy = 'rewake' | 'block-when-away' | 'block-always';
export const STOP_STRATEGIES: readonly StopStrategy[] = ['rewake', 'block-when-away', 'block-always'];

export interface HoldTimeouts {
  /** How long a held Stop waits for a reply before answering `pass`. */
  stop_seconds: number;
  permission_seconds: number;
  question_seconds: number;
}

export interface CompanionConfig {
  server_url: string | null;
  stop_strategy: StopStrategy;
  /** Away turns on automatically after this long without a prompt at the desk. */
  away_after_minutes: number;
  /** Stop polling for replies after this long without activity. */
  max_listen_minutes: number;
  /**
   * Below the hook timeouts the installer sets (3600 s), so the companion always answers before
   * the tool gives up on the hook.
   */
  hold_timeouts: HoldTimeouts;
  /** Reply poll interval while away with an answerable wait open. */
  poll_interval_seconds: number;
  /** While away, sync at least this often so the server can tell the PC is alive. */
  heartbeat_seconds: number;
  /**
   * true (default): whatever is waiting is sent to the queue whether or not the person is at the
   * desk, so the queue always shows it and a plain-text stop can be answered from either place.
   * false: nothing is sent while the person is at the desk (the first design; more private, but a
   * question asked just after a prompt never reaches the phone).
   */
  share_at_desk: boolean;
  /**
   * true (default): when a device of yours asks to read a session's conversation, this PC seals one
   * page of it for your trusted devices only and uploads it; the cloud cannot read it.
   * false: the conversation never leaves this PC.
   */
  share_conversation: boolean;
  /**
   * true (default): also list the sessions and browser tabs Amberlight (the Windows taskbar app)
   * knows about, by reading its status files on this PC. They are shown on the phone but cannot be
   * answered from it, because nothing of DashLamp's holds them open.
   * false: Amberlight's files are never read.
   */
  read_amberlight: boolean;
}

export const DEFAULT_CONFIG: CompanionConfig = {
  server_url: null,
  stop_strategy: 'block-when-away',
  away_after_minutes: 3,
  max_listen_minutes: 120,
  hold_timeouts: { stop_seconds: 3540, permission_seconds: 3540, question_seconds: 3540 },
  poll_interval_seconds: 3,
  heartbeat_seconds: 120,
  share_at_desk: true,
  share_conversation: true,
  read_amberlight: true,
};

function positive(v: unknown, fallback: number, max = 7 * 24 * 3600): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : fallback;
}

export function normalizeConfig(raw: unknown): CompanionConfig {
  const c = isPlainObject(raw) ? raw : {};
  const ht = isPlainObject(c.hold_timeouts) ? c.hold_timeouts : {};
  const d = DEFAULT_CONFIG;
  return {
    server_url: typeof c.server_url === 'string' && c.server_url.trim() !== '' ? c.server_url.trim() : null,
    stop_strategy: STOP_STRATEGIES.includes(c.stop_strategy as StopStrategy)
      ? (c.stop_strategy as StopStrategy)
      : d.stop_strategy,
    away_after_minutes: positive(c.away_after_minutes, d.away_after_minutes),
    max_listen_minutes: positive(c.max_listen_minutes, d.max_listen_minutes),
    hold_timeouts: {
      stop_seconds: positive(ht.stop_seconds, d.hold_timeouts.stop_seconds),
      permission_seconds: positive(ht.permission_seconds, d.hold_timeouts.permission_seconds),
      question_seconds: positive(ht.question_seconds, d.hold_timeouts.question_seconds),
    },
    poll_interval_seconds: positive(c.poll_interval_seconds, d.poll_interval_seconds, 3600),
    heartbeat_seconds: positive(c.heartbeat_seconds, d.heartbeat_seconds),
    share_at_desk: typeof c.share_at_desk === 'boolean' ? c.share_at_desk : d.share_at_desk,
    share_conversation: typeof c.share_conversation === 'boolean' ? c.share_conversation : d.share_conversation,
    read_amberlight: typeof c.read_amberlight === 'boolean' ? c.read_amberlight : d.read_amberlight,
  };
}

export function loadConfig(home: string): { config: CompanionConfig; corrupt: boolean } {
  const r = readJsonFile(statePath(home, 'config'));
  if (r.status === 'ok') return { config: normalizeConfig(r.value), corrupt: false };
  return { config: normalizeConfig({}), corrupt: r.status === 'corrupt' };
}

export function saveConfig(home: string, config: CompanionConfig): void {
  writeJsonAtomic(statePath(home, 'config'), config);
}

/** Loads, applies a change, saves. Unknown keys in the file are dropped. */
export function updateConfig(home: string, change: Partial<CompanionConfig>): CompanionConfig {
  const { config } = loadConfig(home);
  const next = normalizeConfig({ ...config, ...change });
  saveConfig(home, next);
  return next;
}

/**
 * Only https is allowed, except for this machine (http://localhost, 127.0.0.1, [::1]) during
 * development. The PC token travels in every request, so it must never go over plain http.
 */
export function checkServerUrl(url: string): { ok: true; url: string } | { ok: false; message: string } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, message: `Not a valid URL: ${url}` };
  }
  const loopback = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol === 'https:' || (u.protocol === 'http:' && loopback)) {
    return { ok: true, url: `${u.protocol}//${u.host}` };
  }
  return { ok: false, message: 'The server must use https (plain http is only allowed for localhost).' };
}
