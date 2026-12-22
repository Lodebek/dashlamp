import fs from 'node:fs';
import type {
  DecisionEvent,
  PhoneDevicePublic,
  PublicKeyJwk,
  ReplyAck,
  SessionStatus,
  StandingRule,
  AdapterId,
} from '@dashlamp/core';
import { isPlainObject, readJsonFile, writeJsonAtomic } from './fsutil.js';
import { statePath } from './paths.js';

// ---------------------------------------------------------------------------
// credentials.json
// ---------------------------------------------------------------------------

export interface Credentials {
  server_url: string;
  /** dlm_pc_... Never logged, never printed. */
  token: string;
  pc_device_id: string;
  paired_at: number;
}

export function loadCredentials(home: string): Credentials | null {
  const r = readJsonFile(statePath(home, 'credentials'));
  if (r.status !== 'ok' || !isPlainObject(r.value)) return null;
  const v = r.value;
  if (
    typeof v.server_url !== 'string' ||
    typeof v.token !== 'string' ||
    !v.token.startsWith('dlm_pc_') ||
    typeof v.pc_device_id !== 'string' ||
    v.pc_device_id === ''
  ) {
    return null;
  }
  return {
    server_url: v.server_url,
    token: v.token,
    pc_device_id: v.pc_device_id,
    paired_at: typeof v.paired_at === 'number' ? v.paired_at : 0,
  };
}

/** Owner-only where the platform supports it; see writeFileAtomic for what Windows gives. */
export function saveCredentials(home: string, creds: Credentials): void {
  writeJsonAtomic(statePath(home, 'credentials'), creds, 0o600);
}

// ---------------------------------------------------------------------------
// trusted-phones.json: the only place trust is decided.
// ---------------------------------------------------------------------------

export interface TrustedPhone {
  device_id: string;
  name: string;
  jwk: PublicKeyJwk;
  /** Computed on this PC from jwk, never copied from the server. */
  fingerprint: string;
  trusted_at: number;
  /** Set when the server reports the phone revoked or no longer lists it. Never cleared by the server. */
  revoked?: boolean;
  revoked_at?: number;
}

function isJwk(v: unknown): v is PublicKeyJwk {
  return (
    isPlainObject(v) &&
    v.kty === 'EC' &&
    v.crv === 'P-256' &&
    typeof v.x === 'string' &&
    typeof v.y === 'string' &&
    v.x.length > 0 &&
    v.x.length <= 64 &&
    v.y.length > 0 &&
    v.y.length <= 64
  );
}

export function minimalJwk(jwk: PublicKeyJwk): PublicKeyJwk {
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}

export class TrustStore {
  private phones: TrustedPhone[] = [];
  /** True when the file existed but could not be read: nobody is trusted until it is fixed. */
  corrupt = false;

  constructor(private readonly home: string) {
    this.reload();
  }

  reload(): void {
    const r = readJsonFile<{ phones?: unknown }>(statePath(this.home, 'trustedPhones'));
    this.corrupt = r.status === 'corrupt';
    this.phones = [];
    if (r.status !== 'ok' || !isPlainObject(r.value) || !Array.isArray(r.value.phones)) return;
    for (const p of r.value.phones) {
      if (!isPlainObject(p) || typeof p.device_id !== 'string' || !isJwk(p.jwk) || typeof p.fingerprint !== 'string') {
        continue;
      }
      this.phones.push({
        device_id: p.device_id,
        name: typeof p.name === 'string' ? p.name : 'Phone',
        jwk: minimalJwk(p.jwk),
        fingerprint: p.fingerprint,
        trusted_at: typeof p.trusted_at === 'number' ? p.trusted_at : 0,
        revoked: p.revoked === true,
        ...(typeof p.revoked_at === 'number' ? { revoked_at: p.revoked_at } : {}),
      });
    }
  }

  list(): TrustedPhone[] {
    return this.phones.map((p) => ({ ...p }));
  }

  get(deviceId: string): TrustedPhone | undefined {
    return this.phones.find((p) => p.device_id === deviceId);
  }

  trust(phone: Omit<TrustedPhone, 'revoked' | 'revoked_at'>): void {
    this.phones = this.phones.filter((p) => p.device_id !== phone.device_id);
    this.phones.push({ ...phone, jwk: minimalJwk(phone.jwk) });
    this.save();
  }

  untrust(deviceId: string): boolean {
    const before = this.phones.length;
    this.phones = this.phones.filter((p) => p.device_id !== deviceId);
    if (this.phones.length === before) return false;
    this.save();
    return true;
  }

  /**
   * Applies the server's phone list. The server can only take trust away: a phone it reports
   * revoked, or no longer lists at all, is marked revoked here. It can never add or restore trust.
   */
  applyServerList(serverPhones: { device_id: string; revoked: boolean }[], now: number): string[] {
    const changed: string[] = [];
    for (const p of this.phones) {
      if (p.revoked) continue;
      const s = serverPhones.find((x) => x.device_id === p.device_id);
      if (!s || s.revoked) {
        p.revoked = true;
        p.revoked_at = now;
        changed.push(p.device_id);
      }
    }
    if (changed.length > 0) this.save();
    return changed;
  }

  private save(): void {
    writeJsonAtomic(statePath(this.home, 'trustedPhones'), { v: 1, phones: this.phones }, 0o600);
  }
}

// ---------------------------------------------------------------------------
// replay-cache.json: reply ids already delivered, kept until they could no longer verify anyway.
// ---------------------------------------------------------------------------

const MAX_REPLAY_ENTRIES = 20000;

export class ReplayCache {
  private entries = new Map<string, number>();
  corrupt = false;

  constructor(private readonly home: string) {
    const r = readJsonFile<{ entries?: unknown }>(statePath(home, 'replayCache'));
    this.corrupt = r.status === 'corrupt';
    if (r.status === 'ok' && isPlainObject(r.value) && isPlainObject(r.value.entries)) {
      for (const [id, until] of Object.entries(r.value.entries)) {
        if (typeof until === 'number') this.entries.set(id, until);
      }
    }
  }

  has(replyId: string): boolean {
    return this.entries.has(replyId);
  }

  /** Records a reply id and writes the file before returning, so a crash cannot forget it. */
  add(replyId: string, keepUntil: number): void {
    this.entries.set(replyId, keepUntil);
    if (this.entries.size > MAX_REPLAY_ENTRIES) {
      // Drop the entries that expire first; they are the least likely to be replayed in time.
      const sorted = [...this.entries.entries()].sort((a, b) => a[1] - b[1]);
      for (const [id] of sorted.slice(0, this.entries.size - MAX_REPLAY_ENTRIES)) this.entries.delete(id);
    }
    this.save();
  }

  prune(now: number): number {
    let n = 0;
    for (const [id, until] of this.entries) {
      if (until < now) {
        this.entries.delete(id);
        n++;
      }
    }
    if (n > 0) this.save();
    return n;
  }

  get size(): number {
    return this.entries.size;
  }

  private save(): void {
    writeJsonAtomic(statePath(this.home, 'replayCache'), { v: 1, entries: Object.fromEntries(this.entries) });
  }
}

// ---------------------------------------------------------------------------
// cache.json: rules, decision events, phones the server suggested, session registry, pending acks.
// ---------------------------------------------------------------------------

export interface SessionRecord {
  /** `${adapter}:${tool session id}` */
  key: string;
  session_id: string;
  adapter: AdapterId;
  project_slug: string;
  /** Scrubbed and capped. */
  title: string;
  title_source: 'folder' | 'prompt' | 'tool';
  status: SessionStatus;
  /** Scrubbed and capped. */
  current_task?: string;
  /** Claude Code's transcript file for this session. Read on request; never uploaded. */
  transcript_path?: string;
  last_event_seq: number;
  shown_rule_ids: string[];
  updated_at: number;
  /** DashLamp's own read state (see readstate.ts). When the latest turn ended; absent while working or never run. */
  finished_at?: number;
  /** The finish is unread. Survives a restart of this program. */
  unread?: boolean;
  /** Seconds the finished turn ran. */
  ran_seconds?: number;
  /** When the running turn began. */
  turn_started_at?: number;
  /** The session has been given at least one prompt (otherwise it is Ready). */
  prompted?: boolean;
  /**
   * What the session said when it last stopped, as uploaded (scrubbed and capped). Kept so that the
   * same wait is published after a restart of this program, and the phone's signature still matches.
   */
  said?: { excerpt: string; redactions: string[]; incomplete: boolean; opened_at: number };
}

export interface CacheData {
  v: 1;
  rules: StandingRule[];
  events: DecisionEvent[];
  have_event_seq: number;
  phones: PhoneDevicePublic[];
  sessions: SessionRecord[];
  pending_acks: ReplyAck[];
  last_sync_at: number | null;
  server_skew_seconds: number | null;
  /** Ids of phone read marks already applied, so a restart does not apply one twice. */
  applied_marks: string[];
}

export function emptyCache(): CacheData {
  return {
    v: 1,
    rules: [],
    events: [],
    have_event_seq: 0,
    phones: [],
    sessions: [],
    pending_acks: [],
    last_sync_at: null,
    server_skew_seconds: null,
    applied_marks: [],
  };
}

export function loadCache(home: string): CacheData {
  const r = readJsonFile(statePath(home, 'cache'));
  if (r.status !== 'ok' || !isPlainObject(r.value)) return emptyCache();
  const v = r.value;
  const c = emptyCache();
  // The cache was written by this program from validated data; still, read it defensively.
  if (Array.isArray(v.rules)) c.rules = v.rules as StandingRule[];
  if (Array.isArray(v.events)) c.events = v.events as DecisionEvent[];
  if (typeof v.have_event_seq === 'number') c.have_event_seq = v.have_event_seq;
  if (Array.isArray(v.phones)) c.phones = v.phones as PhoneDevicePublic[];
  if (Array.isArray(v.sessions)) {
    c.sessions = (v.sessions as unknown[]).filter(
      (s): s is SessionRecord =>
        isPlainObject(s) && typeof s.key === 'string' && typeof s.session_id === 'string' && Array.isArray(s.shown_rule_ids),
    );
  }
  if (Array.isArray(v.pending_acks)) c.pending_acks = v.pending_acks as ReplyAck[];
  if (typeof v.last_sync_at === 'number') c.last_sync_at = v.last_sync_at;
  if (typeof v.server_skew_seconds === 'number') c.server_skew_seconds = v.server_skew_seconds;
  if (Array.isArray(v.applied_marks)) c.applied_marks = (v.applied_marks as unknown[]).filter((x): x is string => typeof x === 'string').slice(-100);
  return c;
}

export function saveCache(home: string, cache: CacheData): void {
  writeJsonAtomic(statePath(home, 'cache'), cache);
}

export function fileExists(p: string): boolean {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}
