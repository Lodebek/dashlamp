/**
 * Shared contract types. This file is the single source of truth for every shape that
 * crosses a boundary: phone -> cloud -> PC, hook -> companion, companion -> cloud.
 * Change a shape here first, then the code on both sides.
 */

import type { SignedStart, StartAck } from './start.js';
import type { AskAck, SignedAsk } from './ask.js';
import type { LockNotice } from './unlock.js';

/** The product's name. Everything user-visible reads from here. */
export const PRODUCT = {
  name: 'DashLamp',
  slug: 'dashlamp',
  tokenPrefix: 'dlm',
} as const;

export type Uuid = string;
/** Unix time in whole seconds. */
export type UnixSeconds = number;

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

export type DeviceKind = 'pc' | 'phone';

/** Public half of a phone or tablet signing key, as exported by WebCrypto (ECDSA P-256). */
export interface PublicKeyJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  ext?: boolean;
  key_ops?: string[];
}

/** What the cloud tells a PC about a phone that wants to be trusted. The PC decides. */
export interface PhoneDevicePublic {
  device_id: Uuid;
  name: string;
  public_key_jwk: PublicKeyJwk;
  /** Short fingerprint both screens show, for a human to compare. See fingerprint(). */
  fingerprint: string;
  created_at: UnixSeconds;
  revoked: boolean;
  /**
   * The device's reading key (see seal.ts), with the device's own signature vouching for it.
   * Absent until the device has made one. The PC checks the signature against the signing key it
   * recorded when it trusted the device, never against `public_key_jwk` as freshly received.
   */
  reading_key?: ReadingKeyPublic;
  /** What the device signed about its fingerprint or face lock, on or off (unlock.ts). The PC checks it itself. */
  lock?: LockNotice;
}

/** A device's reading key and the statement signature that binds it to the device's signing key. */
export interface ReadingKeyPublic {
  reading_key_jwk: PublicKeyJwk;
  issued_at: UnixSeconds;
  /** base64url ECDSA signature over readingKeyStatementText({ device_id, reading_key_jwk, issued_at }). */
  signature: string;
}

// ---------------------------------------------------------------------------
// Conversations (PC -> cloud -> the person's own devices). Sealed on the PC; the cloud relays.
// ---------------------------------------------------------------------------

/** A device asked to read a session's conversation. The cloud passes this to the session's PC. */
export interface ConversationRequest {
  session_id: Uuid;
  /** Send the page that ends just before this turn index; null means the newest page. */
  before: number | null;
  requested_at: UnixSeconds;
  /** This request's number, which only goes up. The PC sends it back as `answers`. */
  seq?: number;
}

/**
 * One sealed page, as the PC uploads it and as a device downloads it. `sealed` opens to the JSON
 * of a ConversationPage, authenticated against conversationContext({ session_id, pc_device_id,
 * first, total }).
 */
export interface ConversationUpload {
  session_id: Uuid;
  first: number;
  total: number;
  sealed: import('./seal.js').Sealed;
  /** The PC's signature over pcSignedText (core pckeys.ts). Absent from an older PC program. */
  signature?: string;
  /** The `seq` of the request this page answers. Absent from an older PC program. */
  answers?: number;
}

/** How long a request waits for the PC before it is dropped, and how long a sealed page is kept. */
export const CONVERSATION_REQUEST_SECONDS = 120;
export const CONVERSATION_PAGE_KEEP_SECONDS = 3600;
/** The most sealed pages the cloud keeps for one session, and the most requests in one sync answer. */
export const MAX_CONVERSATION_PAGES_PER_SESSION = 4;
export const MAX_CONVERSATION_REQUESTS_PER_SYNC = 8;

// ---------------------------------------------------------------------------
// Signed replies (phone -> cloud -> PC). The cloud relays; only the PC decides.
// ---------------------------------------------------------------------------

export type ReplyAction =
  | 'reply' // free-text answer that makes a stopped agent continue
  | 'permission_allow'
  | 'permission_deny'
  | 'question_answer' // answers to a multiple-choice question the agent asked
  | 'release'; // "leave it for when I am back": frees the waiting hook without input

export interface ReplyPayload {
  /** 'reply': the text handed to the agent. 'permission_deny': optional reason shown to the agent. */
  text?: string;
  /** 'question_answer': question text -> chosen answer label(s). */
  answers?: Record<string, string>;
}

export interface ReplyEnvelope {
  v: 1;
  /** Unique per reply. The PC refuses any reply_id it has seen before. */
  reply_id: Uuid;
  /** The signing phone or tablet. */
  device_id: Uuid;
  /** The PC this reply is meant for. A reply for another PC is refused. */
  pc_device_id: Uuid;
  session_id: Uuid;
  /** The exact wait this answers. Must match a wait that is open right now. */
  wait_event_id: Uuid;
  /**
   * waitDigest() of the wait as the phone received and showed it: 64 lowercase hex characters.
   * The phone computes it from the wait it rendered, never takes it from the server; the PC
   * computes it from what it uploaded and refuses a mismatch (`display_mismatch`). So a server
   * cannot show the person one request and have their approval applied to another.
   */
  wait_digest: string;
  action: ReplyAction;
  payload: ReplyPayload;
  issued_at: UnixSeconds;
  /** At most MAX_REPLY_LIFETIME_SECONDS after issued_at. */
  expires_at: UnixSeconds;
}

export interface SignedReply {
  envelope: ReplyEnvelope;
  /** base64url of the raw 64-byte (r || s) ECDSA P-256 / SHA-256 signature over canonicalJson(envelope). */
  signature: string;
}

export const MAX_REPLY_LIFETIME_SECONDS = 900;
export const MAX_CLOCK_SKEW_SECONDS = 30;
export const MAX_REPLY_TEXT_CHARS = 4000;
/** 'question_answer' limits: entries in `answers`, and UTF-16 length of each question key and answer value. */
export const MAX_ANSWERS = 8;
export const MAX_ANSWER_KEY_CHARS = 1000;
export const MAX_ANSWER_VALUE_CHARS = 2000;

export type ReplyRejection =
  | 'malformed'
  | 'unsupported_version'
  | 'unknown_device'
  | 'revoked_device'
  | 'bad_signature'
  | 'replayed'
  | 'not_yet_valid'
  | 'expired'
  | 'lifetime_too_long'
  | 'wrong_pc'
  | 'no_such_wait'
  /** The wait the phone showed (by wait_digest) is not the wait this PC uploaded. */
  | 'display_mismatch'
  | 'action_not_allowed_for_wait'
  /** permission_allow for a wait whose text was cut or partly hidden before upload (`incomplete`). */
  | 'incomplete_request'
  | 'payload_invalid'
  /** This device has the lock on and the reply carries no proof of an unlock within 12 hours (unlock.ts). */
  | 'not_unlocked'
  /** A high-risk allow without the extra fingerprint or face answer for that exact reply. */
  | 'not_confirmed';

export type VerifyResult =
  | { ok: true; envelope: ReplyEnvelope }
  | { ok: false; reason: ReplyRejection; detail?: string };

// ---------------------------------------------------------------------------
// Sessions and waits (PC -> cloud). Everything here is already scrubbed and capped.
// ---------------------------------------------------------------------------

export type AdapterId = 'claude-code' | 'antigravity' | 'codex' | 'cursor' | 'copilot' | 'browser';

export type SessionStatus =
  | 'WORKING'
  | 'NEEDS_YOU' // stopped and said something that wants an answer
  | 'PERMISSION' // waiting on allow / deny for a tool
  | 'QUESTION' // asked a multiple-choice question
  | 'IDLE' // stopped, nothing asked
  | 'DONE' // session ended
  | 'UNRESPONSIVE'; // no sign of life for a while (derived, never sent by the PC)

export type WaitKind = 'stop' | 'permission' | 'question';

export const CAPS = {
  title: 100,
  currentTask: 140,
  assistantExcerpt: 4000,
  waitDetailJson: 2000,
  ruleBody: 160,
  decisionSummary: 400,
  parkedIdea: 300,
  deviceName: 60,
  projectName: 80,
} as const;

/**
 * Why a session cannot be answered from a device, as its PC knows it. `not_connected`: listed
 * through Amberlight only, DashLamp's hooks never reported for it. `not_listening`: hooks did
 * report once, but the PC has since forgotten the session. `at_pc`: its dialog or stop is at the PC.
 */
export const NO_REPLY_REASONS = ['not_connected', 'ended', 'idle', 'working', 'at_pc', 'needs_update', 'not_listening', 'no_trusted_device', 'chat_tab'] as const;
export type NoReply = (typeof NO_REPLY_REASONS)[number];

export interface SessionSnapshot {
  session_id: Uuid;
  adapter: AdapterId;
  /** Derived from the working folder / repository name. Lowercase, [a-z0-9-]. */
  project_slug: string;
  title: string;
  status: SessionStatus;
  current_task?: string;
  /** Highest decision event this session has been shown. */
  last_event_seq: number;
  updated_at: UnixSeconds;
  /**
   * Attention fields (the attention contract, December 21, 2026). All optional: a PC program from
   * before them sends none, and a server from before them drops them, so each side works with the
   * other. `finished_at`: when the latest turn ended (finished or failed); absent while it is
   * working, asking, or has never run. `unread_since`: the same moment while that finish has not
   * been read, null once it has; absent from a PC that does not report read state at all.
   * `failed`: the turn ended in an error. `ran_seconds`: how long that turn ran, prompt to finish.
   * `ready`: a session that is open and has never been given a turn (grey, but not "idle").
   */
  finished_at?: UnixSeconds;
  unread_since?: UnixSeconds | null;
  failed?: boolean;
  ran_seconds?: number;
  ready?: boolean;
  /** Started from a device and still running: that PC can end it when a device asks. */
  can_end?: boolean;
  /** Set while it cannot be answered from a device. Absent from an older PC program. */
  no_reply?: NoReply;
}

export interface QuestionOption {
  label: string;
  description?: string;
}
export interface QuestionSpec {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

export interface WaitSnapshot {
  wait_event_id: Uuid;
  session_id: Uuid;
  kind: WaitKind;
  /** True when a hook is holding this wait open, so a signed reply can still be delivered. */
  answerable: boolean;
  /** Scrubbed, capped text of what the agent last said (stop) or wants to do (permission). */
  assistant_excerpt: string;
  /** permission: { tool, summary }. question: { questions: QuestionSpec[] }. stop: {}. */
  detail: {
    tool?: string;
    summary?: string;
    questions?: QuestionSpec[];
    /** permission only: why the PC marked this tool call high-risk (risk.ts). */
    risk?: string;
  };
  /** Names of scrubber rules that fired, so the phone can say "2 secrets were hidden". */
  redactions: string[];
  /**
   * True when the text above is not all of what the agent sent: something was cut to fit a cap,
   * hidden by the scrubber, or removed or rewritten as unsafe (invisible or control characters).
   * Set by validateWaitSnapshot, never cleared by it. A permission wait with this set cannot be
   * allowed from the phone: the PC refuses `permission_allow` (`incomplete_request`); deny and
   * release still work. A UI should hide Allow and say the request must be reviewed at the desk.
   */
  incomplete: boolean;
  opened_at: UnixSeconds;
}

/** The members of a wait that the phone shows and that waitDigest() covers. */
export type ShownWait = Pick<
  WaitSnapshot,
  'wait_event_id' | 'session_id' | 'kind' | 'assistant_excerpt' | 'detail' | 'incomplete'
>;

// ---------------------------------------------------------------------------
// Rules and decisions (the extras)
// ---------------------------------------------------------------------------

export interface StandingRule {
  rule_id: Uuid;
  /** null = applies to every project. */
  project_slug: string | null;
  body: string;
  priority: number;
  enabled: boolean;
}

/**
 * At most this many enabled rules per scope (global, or one project). The server's database
 * enforces it on write; the PC enforces it again on what a sync hands it.
 */
export const MAX_ENABLED_RULES_PER_SCOPE = 5;

export type DecisionStatus = 'PROPOSED' | 'ACTIVE' | 'SUPERSEDED' | 'KILLED';
export type DecisionScope = 'project' | 'global';
export type DecisionEventType = 'APPROVED' | 'SUPERSEDED' | 'KILLED';

/** Append-only. event_seq is assigned when the event happens, never when a decision is proposed. */
export interface DecisionEvent {
  event_seq: number;
  decision_id: Uuid;
  /** null = global. */
  project_slug: string | null;
  event_type: DecisionEventType;
  /** Text of the decision at the time of the event. */
  summary: string;
  /** For SUPERSEDED: text of the decision that replaces it, if known. */
  replaced_by_summary?: string;
  created_at: UnixSeconds;
}

// ---------------------------------------------------------------------------
// PC <-> cloud sync. One round trip carries everything, so the backend wakes once.
// ---------------------------------------------------------------------------

export interface ReplyAck {
  reply_id: Uuid;
  result: 'delivered' | 'rejected';
  reason?: ReplyRejection;
}

/**
 * Phone to PC, as plain data (the attention contract, section 5): "this finish of this session was
 * read / is unread again". It is not signed. The PC applies it only to a session it knows and the
 * finish it currently has, changes the unread mark and nothing else (never Needs you, never anything
 * a session receives or runs), and rate-limits and logs it.
 */
export interface ReadMark {
  /** Unique per request; the PC ignores one it has already applied. */
  mark_id: Uuid;
  session_id: Uuid;
  action: 'read' | 'unread';
  /** The `finished_at` the phone was looking at. A mark for any other finish is dropped. */
  finished_at: UnixSeconds;
}

/** Marks older than this are dropped by the server and by the PC; the PC applies at most this many a minute. */
export const READ_MARK_MAX_AGE_SECONDS = 600;
export const READ_MARK_MAX_PER_MINUTE = 30;
export const MAX_READ_MARKS_PER_SYNC = 50;
/** A turn that ran longer than this is worth a quiet push (level 2); a Needs you that waited this long is pushed even at the desk. */
export const LONG_TURN_SECONDS = 600;

export interface PcSyncRequest {
  away: boolean;
  /** Full current picture; the server replaces what it holds for this PC. */
  sessions: SessionSnapshot[];
  waits: WaitSnapshot[];
  acks: ReplyAck[];
  /** The PC already has events up to and including this one. */
  have_event_seq: number;
  /** What became of starts the server handed this PC (start.ts). Sent only when there are some. */
  start_acks?: StartAck[];
  /** What became of requests to end a session or show the code (ask.ts). Sent only when there are some. */
  ask_acks?: AskAck[];
}

export interface PcSyncResponse {
  /** Files a device added, waiting for this PC to collect (core drop.ts). */
  drop_requests?: import('./drop.js').DropRequest[];
  /** Signed starts from the person's devices waiting for this PC (start.ts). Present only when there are some. */
  start_requests?: SignedStart[];
  /** Signed requests to end a session or show the code (ask.ts). */
  ask_requests?: SignedAsk[];
  server_time: UnixSeconds;
  pc_device_id: Uuid;
  replies: SignedReply[];
  events: DecisionEvent[];
  rules: StandingRule[];
  /** Phones registered on the account. Trust is decided and stored on the PC, not here. */
  phones: PhoneDevicePublic[];
  /**
   * The account's change counter as of this answer, and the key for reading its cached copy at
   * /api/v1/mark/<key>. A hint for when to sync next, nothing more. Absent on older servers.
   */
  mark?: number;
  mark_key?: string;
  /**
   * How many more seconds a person is looking at a page of this account (0: nobody). Only ever
   * changes how often this PC looks at the change counter; it is never an instruction. Absent on older servers.
   */
  looking_for_seconds?: number;
  /** Conversations a device is waiting to read, for sessions this PC owns. Absent on older servers. */
  conversation_requests?: ConversationRequest[];
  /** Files a device is waiting to open (made.ts). Absent on older servers. */
  file_requests?: import('./made.js').FileRequest[];
  /** Read / unread requests from a phone, for sessions this PC owns. Absent on older servers. See ReadMark. */
  read_marks?: ReadMark[];
}

/** Lightweight poll used only while something is waiting and the user is away. */
export interface PcRepliesResponse {
  server_time: UnixSeconds;
  replies: SignedReply[];
  /** Changes when a phone is added or revoked; the PC syncs when it sees a new value. Absent on older servers. */
  phones_mark?: string;
  /** See PcSyncResponse. Absent on older servers. */
  mark?: number;
  mark_key?: string;
  /** See PcSyncResponse. Absent on older servers. */
  looking_for_seconds?: number;
}

// ---------------------------------------------------------------------------
// Hook <-> companion (local pipe, newline-delimited JSON)
// ---------------------------------------------------------------------------

export type HookEvent =
  | 'SessionStart'
  | 'UserPromptSubmit'
  | 'Stop'
  | 'PermissionRequest'
  | 'AskUserQuestion'
  | 'Notification'
  | 'SessionEnd';

export interface HookRequest {
  t: 'hook';
  adapter: AdapterId;
  event: HookEvent;
  /**
   * How a Stop hook was registered: 'block' (the tool is held until we answer) or
   * 'rewake' (a background hook that wakes an idle session). Ignored for other events.
   */
  mode?: 'block' | 'rewake' | 'listen';
  /** The hook's stdin JSON, untouched. */
  payload: Record<string, unknown>;
}

export type HookResult =
  /** Print nothing, exit 0: the tool behaves as if no hook ran. */
  | { t: 'result'; action: 'pass' }
  /** UserPromptSubmit / SessionStart: add this text to the agent's context. */
  | { t: 'result'; action: 'context'; text: string }
  /** Stop: make the agent keep going, with this text as the reason. */
  | { t: 'result'; action: 'continue'; text: string }
  /** PermissionRequest. */
  | { t: 'result'; action: 'permission'; behavior: 'allow' | 'deny'; message?: string }
  /** AskUserQuestion. */
  | { t: 'result'; action: 'answers'; answers: Record<string, string> };

export type CompanionCommand =
  | { t: 'cmd'; cmd: 'status' }
  | { t: 'cmd'; cmd: 'away'; on: boolean }
  | { t: 'cmd'; cmd: 'phones' }
  | { t: 'cmd'; cmd: 'trust'; fingerprint: string }
  | { t: 'cmd'; cmd: 'untrust'; device_id: Uuid }
  | { t: 'cmd'; cmd: 'sync' }
  | { t: 'cmd'; cmd: 'shutdown' };

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/** 'pc': the companion. 'mcp': an MCP client (propose only). 'demo': short-lived, judged app only. */
export type TokenScope = 'pc' | 'mcp' | 'demo';

export interface ParsedToken {
  scope: TokenScope;
  key_id: string;
  /** Present on demo tokens only. */
  expires_at?: UnixSeconds;
}

// ---------------------------------------------------------------------------
// API error envelope (every route)
// ---------------------------------------------------------------------------

export interface ApiError {
  ok: false;
  errorCode: string;
  message: string;
}
export type ApiResult<T> = ({ ok: true } & T) | ApiError;
