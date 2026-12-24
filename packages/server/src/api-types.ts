/**
 * Response shapes of the routes core does not define (the signed-in /me routes, pairing, MCP
 * results). PC routes return core's PcSyncResponse and PcRepliesResponse exactly. Every success
 * body also carries `ok: true`; every failure is core's ApiError `{ ok: false, errorCode, message }`.
 */
import type {
  AdapterId,
  DecisionEvent,
  DecisionScope,
  DecisionStatus,
  NoReply,
  PhoneDevicePublic,
  ReadingKeyPublic,
  Sealed,
  ReplyAction,
  ReplyRejection,
  SessionStatus,
  StandingRule,
  TokenScope,
  WaitSnapshot,
} from '@dashlamp/core';

export type ReplyDeliveryStatus =
  /** Stored, waiting for the PC to collect and verify it. */
  | 'queued'
  /** The PC verified it and handed it to the agent. */
  | 'delivered'
  /** The PC (or the server, for a revoked device) refused it; `reason` says why. */
  | 'rejected'
  /** Nobody collected it within the queue time; wiped. */
  | 'expired'
  /** The wait closed before the PC collected it ("this session moved on"); wiped. */
  | 'withdrawn';

export interface ReplyInfo {
  reply_id: string;
  device_id: string;
  pc_device_id: string;
  session_id: string;
  wait_event_id: string;
  action: ReplyAction;
  status: ReplyDeliveryStatus;
  reason: ReplyRejection | null;
  created_at: number;
  expires_at: number;
  settled_at: number | null;
}

export interface PcInfo {
  device_id: string;
  name: string;
  platform: string;
  away: boolean;
  created_at: number;
  last_seen_at: number | null;
  revoked: boolean;
  /**
   * Whether the PC can be reached, as the server judged it for this answer (src/reach.ts).
   * "checking" means it was just asked to check in; read the queue again at reach_recheck_at.
   */
  reach: 'online' | 'checking' | 'unreachable' | 'never_synced';
}

export interface QueueSession {
  pc_device_id: string;
  session_id: string;
  project_slug: string;
  adapter: AdapterId;
  title: string;
  /** UNRESPONSIVE is derived here when the PC went quiet while the session was WORKING. */
  status: SessionStatus;
  current_task: string | null;
  updated_at: number;
  /** When the PC last reported this session. */
  synced_at: number;
  /**
   * Attention fields (see core SessionSnapshot). `reports_unread` is true when the PC program
   * reports read state at all; an older PC program does not, and then the other four are null/false
   * and a phone cannot mark that session read or unread.
   */
  reports_unread: boolean;
  finished_at: number | null;
  /** Set while the latest finish is unread (equals finished_at); null once read. */
  unread_since: number | null;
  failed: boolean;
  ran_seconds: number | null;
  /** Open and never given a turn: grey, but "Ready", not "Idle". */
  ready: boolean;
  /** Started from a device and still running, so a device can end it. */
  can_end?: boolean;
  /** Why it cannot be answered from a device (core NoReply). */
  no_reply?: NoReply;
}

/**
 * One AI chat tab the browser extension reported. Shaped like a session so the page can group it
 * the same way: `session_id` is the tab's id, `pc_device_id` the browser's, `adapter` 'browser'.
 * It never has a wait and nothing can be sent to it.
 */
export interface BrowserSession extends QueueSession {
  browser: { site: string; browser_name: string; device_name: string };
}

/** POST /api/v1/me/browser-tabs */
export interface BrowserTabsResponse {
  stored: number;
}

export interface QueueWait extends WaitSnapshot {
  pc_device_id: string;
  /** A reply already on its way for this wait, if any (only one is allowed at a time). */
  queued_reply_id: string | null;
}

/** GET /api/v1/me/queue */
export interface QueueResponse {
  server_time: number;
  /** True when any live PC says its person is away. */
  away: boolean;
  pcs: PcInfo[];
  phones: PhoneDevicePublic[];
  /** Waiting sessions first (oldest wait first), then working, idle, unresponsive, done. */
  sessions: QueueSession[];
  /** Chat tabs from the browser extension, in the order of `sessions`. Absent from an older server. */
  browser_sessions?: BrowserSession[];
  waits: QueueWait[];
  /** The 20 most recent replies and what became of them. */
  replies: ReplyInfo[];
  /**
   * The account's change counter as of this answer, and the key for reading its cached copy at
   * /api/v1/mark/<key>. A page asks that instead of asking for the whole queue again.
   */
  mark: number;
  mark_key: string;
  /** Set while a PC is "checking": when to read the queue again if nothing has changed by then. */
  reach_recheck_at: number | null;
}

/** POST /api/v1/me/sessions/:session_id/mark: { action: 'read' | 'unread', finished_at } */
export interface MarkResponse {
  session_id: string;
  unread_since: number | null;
}

/** POST /api/v1/me/marks/read-all */
export interface MarkAllResponse {
  /** How many sessions were marked read. Sessions that need you are never among them. */
  marked: number;
}

/** What a phone wants pushed to it (GET and PUT /api/v1/me/notify-prefs/:device_id). */
export interface NotifyPrefs {
  /** Level 1: Needs you and Failed. */
  level1: boolean;
  /** Level 2: New results that took over ten minutes. */
  level2: boolean;
  /** Also push Needs you and Failed at once while the person is at the PC. Off unless chosen; absent reads as off. */
  atDesk: boolean;
  /** Show the question (and run time) in a notification. Default on; absent reads as on. When off a body says only that there is something to read. */
  showQuestion: boolean;
  /** Quiet hours: no push inside them. `start` and `end` are "HH:MM" on `tz`'s clock; start may be later than end (overnight). */
  quiet: { start: string; end: string; tz: string } | null;
  /** Sessions this phone is never pushed about. */
  muted: string[];
  /** Sessions whose next finish is treated as level 1; each is removed once that finish has been decided. */
  watch: string[];
}

export interface NotifyPrefsResponse {
  device_id: string;
  prefs: NotifyPrefs;
}

/** POST /api/v1/me/replies (201) and GET /api/v1/me/replies/:id */
export interface ReplyResponse {
  reply: ReplyInfo;
}

/** POST /api/v1/me/devices (201) */
export interface DeviceRegisterResponse {
  device: PhoneDevicePublic;
}

/** DELETE /api/v1/me/devices/:id */
export interface DeviceRevokeResponse {
  device_id: string;
  revoked: true;
}

/** PUT /api/v1/me/devices/:device_id/reading-key (phones only) */
export interface ReadingKeyResponse {
  device_id: string;
  reading_key: ReadingKeyPublic;
}

/** POST /api/v1/me/sessions/:session_id/conversation */
/** POST /api/v1/me/looking: when this "someone is looking" lasts until. Changes only how often a PC checks the counter. */
export interface LookingResponse {
  looking_until: number;
}

export interface ConversationAskResponse {
  requested_at: number;
  /** This request's number: a page whose `answers` is at least this was made for it or later. */
  request: number;
  /** The PC that will be asked. */
  pc_device_id: string;
}

/** One stored page, exactly as the PC sealed it. Only the person's own devices can open `sealed`. */
export interface ConversationPageInfo {
  first: number;
  total: number;
  sealed: Sealed;
  uploaded_at: number;
  signature?: string;
  /** The number of the request this page answers; absent from an older PC program. */
  answers?: number;
}

/** GET /api/v1/me/sessions/:session_id/conversation */
export interface ConversationReadResponse {
  pc_device_id: string;
  /** Pages uploaded within the last hour, first turn first. */
  pages: ConversationPageInfo[];
  /** True while a request newer than two minutes is still waiting for the PC. */
  pending: boolean;
  /** The sealed list of files the session made (core MadeList), when the PC has sent one in the last hour. */
  files: { sealed: Sealed; uploaded_at: number; signature?: string } | null;
}

/** POST/GET/DELETE /api/v1/me/drops and POST .../chunks: one send of added files. */
export interface DropResponse {
  request_id: string;
  pc_device_id: string;
  status: 'uploading' | 'ready' | 'taken' | 'added' | 'refused' | 'withdrawn';
  /** core DropRefusal, when refused. */
  reason: string | null;
  /** Which file the reason is about, counted from 0. */
  file: number | null;
  /** Added, and the session hears of it when it stops. */
  held: boolean;
  /** Chunks the server has, as [file, part]. */
  have: [number, number][];
}

/** POST /api/v1/me/sessions/:session_id/files/:file_id */
export interface FileAskResponse {
  /** The PC that will be asked. */
  pc_device_id: string;
}

/** GET /api/v1/me/sessions/:session_id/files/:file_id */
export interface FileStatusResponse {
  pc_device_id: string;
  /** How many chunks the file has (0 while none has arrived), its size, and how many are here. */
  parts: number;
  size: number;
  have: number;
  /** A request is still open for the PC to answer. */
  pending: boolean;
  /** Why the request will not be answered. */
  refused: 'too_much_waiting' | 'gone' | null;
}

/** GET /api/v1/me/sessions/:session_id/files/:file_id/chunks/:part */
export interface FileChunkResponse {
  pc_device_id: string;
  part: number;
  parts: number;
  size: number;
  sealed: Sealed;
}

/** POST /api/v1/pc/conversation */
export interface ConversationUploadResponse {
  stored: true;
}

/** PATCH /api/v1/me/devices/:id (PCs only) */
export interface DeviceRenameResponse {
  device_id: string;
  name: string;
}

/** POST /api/v1/pair/start */
export interface PairStartResponse {
  expires_at: number;
}

/** POST /api/v1/pair/claim */
/**
 * POST /api/v1/pair/claim. `account_label` names the account that approved the code (its email
 * where the sign-in provider supplies one, otherwise its user id); the PC shows it and asks before
 * it keeps the token.
 */
export type PairClaimResponse =
  | { status: 'pending' }
  | { status: 'approved'; token: string; pc_device_id: string; account_label: string };

/** POST /api/v1/me/pair/approve, step one ({ code }): what the person is about to approve. */
export interface PairLookupResponse {
  step: 'confirm';
  pairing: { name: string; platform: string; expires_at: number };
}

/**
 * POST /api/v1/me/pair/approve, step two ({ code, confirm: true, name? }). `name` is the one the
 * person chose, or the PC's own when they sent none.
 */
export interface PairApprovedResponse {
  step: 'approved';
  pc_device_id: string;
  name: string;
  platform: string;
}

export interface RuleInfo extends StandingRule {
  created_at: number;
  updated_at: number;
}

/** GET /api/v1/me/rules */
export interface RulesResponse {
  rules: RuleInfo[];
  /** The caps the server enforces, for the UI to show "3 of 5". */
  limits: { enabled_per_scope: 5; body_chars: number };
}

/** POST /api/v1/me/rules (201), PATCH /api/v1/me/rules/:id */
export interface RuleResponse {
  rule: RuleInfo;
}

export interface DecisionInfo {
  decision_id: string;
  scope: DecisionScope;
  project_slug: string | null;
  summary: string;
  status: DecisionStatus;
  source: 'mcp' | 'web';
  superseded_by: string | null;
  created_at: number;
  decided_at: number | null;
}

/** GET /api/v1/me/decisions */
export interface DecisionsResponse {
  decisions: DecisionInfo[];
  /** Whether search used trigram similarity (true) or plain substring matching (false). */
  search: 'trigram' | 'substring' | null;
}

/** POST /api/v1/me/decisions/:id/approve|kill|supersede */
export interface DecisionActionResponse {
  decision: DecisionInfo;
  /** For supersede: the decision that replaces it. */
  replacement?: DecisionInfo;
  /** Events this action appended, in sequence order (none when killing a mere proposal). */
  events: DecisionEvent[];
}

export interface TokenInfo {
  token_id: string;
  scope: TokenScope;
  label: string;
  device_id: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
  revoked: boolean;
}

/** GET /api/v1/me/tokens */
export interface TokensResponse {
  tokens: TokenInfo[];
}

/** POST /api/v1/me/tokens (201). The plaintext token appears here once and is never stored. */
export interface TokenCreatedResponse {
  token: string;
  token_info: TokenInfo;
}

/** DELETE /api/v1/me/tokens/:id */
export interface TokenRevokeResponse {
  token_id: string;
  revoked: true;
}

/** One device that has notifications on. */
export interface NotificationSubscriptionInfo {
  device_id: string;
  /** sha256 hex of the address the server holds, so a device can check it is still its current one. */
  endpoint_hash: string;
  created_at: number;
}

/** GET /api/v1/me/notifications */
export interface NotificationsResponse {
  /** False when this server has no VAPID keys: notifications cannot be turned on here. */
  available: boolean;
  /** The VAPID public key (base64url), which a browser needs to subscribe; null when not available. */
  public_key: string | null;
  subscriptions: NotificationSubscriptionInfo[];
}

/** POST /api/v1/me/notifications (201) */
export interface NotificationSubscribeResponse {
  subscription: NotificationSubscriptionInfo;
}

/** POST /api/v1/me/notifications/:id/test: one push to that phone, so the person can see it arrive. */
export interface NotificationTestResponse {
  device_id: string;
  sent: boolean;
  /** Why not, when it was not sent (short, no addresses). */
  reason: string | null;
}

/** DELETE /api/v1/me/notifications/:id */
export interface NotificationUnsubscribeResponse {
  device_id: string;
  notifications: false;
}

/** GET /api/health */
export interface HealthResponse {
  service: string;
  time: number;
}

/** GET /api/health/db */
export interface HealthDbResponse {
  db: 'up';
  /** Round trip of one trivial query, in milliseconds, measured on the server. */
  db_ms: number;
  /** Seconds since that query ran. Results are kept for a while, so this is often not 0. */
  age_s: number;
}

// -- starting a session from a device -----------------------------------------

export interface FoldersResponse {
  /** Each PC's offered folders, sealed for the person's trusted devices. */
  folders: { pc_device_id: string; sealed: Sealed }[];
}

export interface StartResponse {
  request_id: string;
  pc_device_id: string;
  status: 'queued' | 'taken' | 'started' | 'refused' | 'withdrawn' | 'expired';
  /** A StartRefusal code when refused. */
  reason: string | null;
  session_id: string | null;
}

/** POST /api/v1/me/asks and GET /api/v1/me/asks/:id */
export interface AskResponse {
  request_id: string;
  pc_device_id: string;
  kind: 'end' | 'show_code';
  status: 'queued' | 'taken' | 'done' | 'refused' | 'expired';
  reason: string | null;
}
