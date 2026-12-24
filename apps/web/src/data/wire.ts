/**
 * Response bodies of the signed-in API, exactly as the server sends them.
 *
 * MIRROR of packages/server/src/api-types.ts (only the parts this app reads). The web app does
 * not depend on @dashlamp/server, so these are copied by hand: change them together. Shapes
 * shared with the PC (waits, rules, phones, decision events) come from core unchanged.
 * Screens never see these; src/data/api.ts maps them to the view types in ./types.
 */
import type {
  AdapterId,
  DecisionScope,
  DecisionStatus,
  NoReply,
  PhoneDevicePublic,
  ReplyAction,
  ReplyRejection,
  SessionStatus,
  StandingRule,
  UnixSeconds,
  Uuid,
  WaitSnapshot,
} from '@/lib/core';

export type ReplyDeliveryStatus = 'queued' | 'delivered' | 'rejected' | 'expired' | 'withdrawn';

export interface ReplyInfo {
  reply_id: Uuid;
  device_id: Uuid;
  pc_device_id: Uuid;
  session_id: Uuid;
  wait_event_id: Uuid;
  action: ReplyAction;
  status: ReplyDeliveryStatus;
  reason: ReplyRejection | null;
  created_at: UnixSeconds;
  expires_at: UnixSeconds;
  settled_at: UnixSeconds | null;
}

export interface PcInfo {
  device_id: Uuid;
  /** The computer's published public keys (core PcPublicKeys). Unchecked until parsed. */
  keys?: unknown;
  name: string;
  /** Free text from the PC, e.g. "win32", "darwin", "linux". */
  platform: string;
  away: boolean;
  created_at: UnixSeconds;
  last_seen_at: UnixSeconds | null;
  revoked: boolean;
  /**
   * Whether the PC can be reached, as the server judged it (packages/server/src/reach.ts).
   * "checking": it was just asked to check in. Absent from a server that does not send it.
   */
  reach?: 'online' | 'checking' | 'unreachable' | 'never_synced';
}

export interface QueueSession {
  pc_device_id: Uuid;
  session_id: Uuid;
  project_slug: string;
  adapter: AdapterId;
  title: string;
  status: SessionStatus;
  current_task: string | null;
  updated_at: UnixSeconds;
  synced_at: UnixSeconds;
  /**
   * Attention state (notes/ATTENTION-CONTRACT.md). All absent from a server that predates it.
   * reports_unread false: the PC program cannot report read state (see src/lib/queue-groups.ts).
   */
  reports_unread?: boolean;
  /** When the latest turn finished (seconds), or null. */
  finished_at?: UnixSeconds | null;
  /** Set (equal to finished_at) while the latest finish is unread. */
  unread_since?: UnixSeconds | null;
  failed?: boolean;
  /** Whole seconds the last turn ran, or null. */
  ran_seconds?: number | null;
  /** Never started a turn (today's READY). */
  ready?: boolean;
  /** Started from a device and still running, so a device can end it. */
  can_end?: boolean;
  /** Why it cannot be answered from a device (core NoReply). */
  no_reply?: NoReply;
}

export interface QueueWait extends WaitSnapshot {
  pc_device_id: Uuid;
  queued_reply_id: Uuid | null;
}

/** GET /api/v1/me/queue */
/** A browser chat tab the extension reported (server api-types BrowserSession): shaped like a session, never with a wait. */
export interface BrowserSession extends QueueSession {
  browser: { site: string; browser_name: string; device_name: string };
}

export interface QueueResponse {
  server_time: UnixSeconds;
  away: boolean;
  pcs: PcInfo[];
  phones: PhoneDevicePublic[];
  sessions: QueueSession[];
  /** Absent from an older server. */
  browser_sessions?: BrowserSession[];
  waits: QueueWait[];
  /** The 20 most recent replies, newest first. */
  replies: ReplyInfo[];
  /** The account's change counter at this answer, and the key for its cached copy (src/lib/change-signal.ts). */
  mark?: number;
  mark_key?: string;
  /** Set while a PC is "checking": when to read the queue again if nothing has changed by then. */
  reach_recheck_at?: UnixSeconds | null;
}

/** POST /api/v1/me/replies (201), GET /api/v1/me/replies/:id */
export interface ReplyResponse {
  reply: ReplyInfo;
}

/** POST /api/v1/me/devices (201) */
export interface DeviceRegisterResponse {
  device: PhoneDevicePublic;
}

/** PATCH /api/v1/me/devices/:id (PCs only) */
export interface DeviceRenameResponse {
  device_id: Uuid;
  name: string;
}

/** POST /api/v1/me/pair/approve, step one ({ code }) */
export interface PairLookupResponse {
  step: 'confirm';
  pairing: { name: string; platform: string; expires_at: UnixSeconds };
}

/** POST /api/v1/me/pair/approve, step two ({ code, confirm: true, name? }); `name` is what the PC is now called */
export interface PairApprovedResponse {
  step: 'approved';
  pc_device_id: Uuid;
  name: string;
  platform: string;
}

export interface RuleInfo extends StandingRule {
  created_at: UnixSeconds;
  updated_at: UnixSeconds;
}

/** GET /api/v1/me/rules */
export interface RulesResponse {
  rules: RuleInfo[];
  limits: { enabled_per_scope: number; body_chars: number };
}

/** POST /api/v1/me/rules (201), PATCH /api/v1/me/rules/:id */
export interface RuleResponse {
  rule: RuleInfo;
}

export interface DecisionInfo {
  decision_id: Uuid;
  scope: DecisionScope;
  project_slug: string | null;
  summary: string;
  status: DecisionStatus;
  source: 'mcp' | 'web';
  superseded_by: Uuid | null;
  created_at: UnixSeconds;
  decided_at: UnixSeconds | null;
}

/** GET /api/v1/me/decisions */
export interface DecisionsResponse {
  decisions: DecisionInfo[];
  search: 'trigram' | 'substring' | null;
}

export interface NotificationSubscriptionInfo {
  device_id: Uuid;
  /** SHA-256 (hex) of the address the server holds; the address itself is never sent back. */
  endpoint_hash: string;
  created_at: UnixSeconds;
}

/** GET /api/v1/me/notifications */
export interface NotificationsResponse {
  /** False when this server has no notification keys set up. */
  available: boolean;
  /** base64url of the server's public key (the browser's applicationServerKey), or null. */
  public_key: string | null;
  subscriptions: NotificationSubscriptionInfo[];
}

/** POST /api/v1/me/notifications (201) */
export interface NotificationSubscribeResponse {
  subscription: NotificationSubscriptionInfo;
}

/** GET /api/v1/me/sessions/:id/conversation: sealed pages, still closed. */
export interface ConversationListResponse {
  pc_device_id: Uuid;
  /** signature: the computer's own, over the sealed page and where it belongs. */
  pages: Array<{ first: number; total: number; sealed: unknown; uploaded_at: UnixSeconds; signature?: string; answers?: number }>;
  /** Set while a request for a page is waiting for the PC. */
  pending?: unknown;
  /** The sealed list of files the session made. */
  files?: { sealed: unknown; uploaded_at: UnixSeconds; signature?: string } | null;
}

/** POST/GET/DELETE /api/v1/me/drops and POST .../chunks: one send of added files. */
export interface DropResponse {
  request_id: Uuid;
  pc_device_id: Uuid;
  status: 'uploading' | 'ready' | 'taken' | 'added' | 'refused' | 'withdrawn';
  reason: string | null;
  /** Which file the reason is about, counted from 0. */
  file: number | null;
  /** Added, and the session hears of it when it stops. */
  held: boolean;
  /** Pieces the server has, as [file, part]. */
  have: [number, number][];
}

/** POST /api/v1/me/sessions/:session_id/mark ({ action, finished_at }) */
export interface MarkResponse {
  ok: true;
  session_id: Uuid;
  unread_since: UnixSeconds | null;
}

/** POST /api/v1/me/marks/read-all ({}) */
export interface MarkAllResponse {
  ok: true;
  marked: number;
}

/** This device's notification choices, GET and PUT /api/v1/me/notify-prefs/:device_id */
export interface NotifyPrefsWire {
  level1: boolean;
  level2: boolean;
  atDesk: boolean;
  showQuestion: boolean;
  quiet: { start: string; end: string; tz: string } | null;
  /** Session ids, at most 50 each. */
  muted: string[];
  watch: string[];
}

export interface NotifyPrefsResponse {
  ok: true;
  device_id: Uuid;
  prefs: NotifyPrefsWire;
}

/** GET /api/v1/me/folders: each computer's offered folders, sealed for this account's devices. */
export interface FoldersResponse {
  folders: { pc_device_id: Uuid; sealed: unknown }[];
}

/** POST, GET and DELETE /api/v1/me/starts. */
export interface StartResponse {
  request_id: Uuid;
  pc_device_id: Uuid;
  status: 'queued' | 'taken' | 'started' | 'refused' | 'withdrawn' | 'expired';
  reason: string | null;
  session_id: Uuid | null;
}

/** POST /api/v1/me/asks and GET /api/v1/me/asks/:id. */
export interface AskResponse {
  request_id: Uuid;
  pc_device_id: Uuid;
  kind: 'end' | 'show_code';
  status: 'queued' | 'taken' | 'done' | 'refused' | 'expired';
  reason: string | null;
}
