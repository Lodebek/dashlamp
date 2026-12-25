/**
 * What the screens render. src/data/api.ts builds these from the signed-in API (/api/v1/me/*,
 * raw shapes in ./wire); wire shapes shared with the PC live in packages/core and are reused here.
 * Fields the server does not send are derived in api.ts, and each says so where it is declared.
 */
import type {
  AdapterId,
  DecisionScope,
  DecisionStatus,
  PublicKeyJwk,
  ReplyAction,
  ReplyPayload,
  SessionSnapshot,
  StandingRule,
  UnixSeconds,
  Uuid,
  WaitSnapshot,
} from '@/lib/core';
import type { MadeFile, PcPublicKeys } from '@/lib/core';
import type { OpenedPage } from '@/lib/conversation-merge';
import type { RefusalReason } from '@/lib/reasons';

/** 'other' when the PC reported a platform this app does not name. */
export type Platform = 'windows' | 'macos' | 'linux' | 'other';

/**
 * Whether a PC can be reached, as the server judged it. A PC checks in only when it has news, so
 * the server asks one that has been quiet to check in when someone looks; "checking" is the
 * moment between asking and the answer.
 * The phone cannot tell "asleep" from "program not running"; the UI names both.
 */
export type PcConnection = 'online' | 'checking' | 'unreachable' | 'never_synced';

/**
 * The server does not store whether a signing device is a phone or a tablet. Only this browser
 * knows what it chose for itself; every other device is null (shown with the phone icon).
 */
export type SignerKind = 'phone' | 'tablet' | null;

/** A session as the queue lists it (the server does not send the PC-side event pointer). */
export type SessionView = Omit<SessionSnapshot, 'last_event_seq' | keyof SessionAttention> & SessionAttention;

/**
 * What the Attention contract adds to a session (notes/ATTENTION-CONTRACT.md). Defaults when the
 * server sends nothing: reports_unread false, everything else null/false.
 */
export interface SessionAttention {
  /** False when the PC program cannot report read state; then unread is inferred from an open stop wait. */
  reports_unread: boolean;
  finished_at: UnixSeconds | null;
  /** Set (equal to finished_at) while the latest finish is unread. */
  unread_since: UnixSeconds | null;
  failed: boolean;
  ran_seconds: number | null;
  /** Never started a turn: shown as Ready inside Idle. */
  ready: boolean;
}

export interface PcView {
  device_id: Uuid;
  name: string;
  platform: Platform;
  paired_at: UnixSeconds;
  last_sync_at: UnixSeconds | null;
  connection: PcConnection;
  /** As last reported by the PC. While at the desk, nothing new leaves the PC. */
  away: boolean;
  revoked: boolean;
  /** The computer's published public keys, when it has published usable ones. */
  keys?: PcPublicKeys;
}

export interface PhoneView {
  device_id: Uuid;
  kind: SignerKind;
  name: string;
  fingerprint: string;
  created_at: UnixSeconds;
  /** Its newest reply among the account's recent replies; null if none is that recent. */
  last_used_at: UnixSeconds | null;
  revoked: boolean;
  /**
   * PCs whose latest verdict on a reply from this key was "delivered". Trust is decided on the PC
   * and the PC does not report it, so this can only confirm trust, never rule it out.
   */
  trusted_by: Uuid[];
  /** PCs whose latest verdict on a reply from this key was "unknown_device" (not trusted there). */
  untrusted_by: Uuid[];
}

/** This browser's own signing identity, if it has one. */
export interface ThisDevice {
  device_id: Uuid;
  kind: SignerKind;
  name: string;
  fingerprint: string;
  public_key_jwk: PublicKeyJwk;
  /** Names of the PCs seen accepting a reply from this key (see PhoneView.trusted_by). Empty = not confirmed yet. */
  trusted_by: string[];
  /** Names of the PCs whose last verdict was "not a device I trust". */
  untrusted_by: string[];
  revoked: boolean;
}

export interface QueueItem {
  session: SessionView;
  pc_device_id: Uuid;
  /** The open wait, if the session is waiting on the user. */
  wait: WaitSnapshot | null;
  /** Set for a chat tab the browser extension reported: what the row is called instead of a tool and a PC. */
  browser?: BrowserOrigin;
}

export interface BrowserOrigin {
  /** The site's name, e.g. "Claude". */
  site: string;
  /** e.g. "Chrome on Windows PC". */
  device: string;
}

export interface QueueView {
  server_time: UnixSeconds;
  /**
   * 'waking' while the database is resuming from its pause. The API has no signal for this yet,
   * so it is always 'ok' for now.
   */
  backend: 'ok' | 'waking';
  /** When the request that brought this list was made (this device's clock, in ms). */
  requested_ms?: number;
  /** Seconds the wake-up is expected to take, when waking. */
  waking_eta_s?: number;
  pcs: PcView[];
  items: QueueItem[];
  /** From GET /api/v1/me/decisions?status=PROPOSED (the queue response does not carry it). */
  proposed_decisions: number;
  setup: SetupSummary;
  /** Set while a PC is being asked to check in: read the queue again at this time if nothing changed. */
  reach_recheck_at: UnixSeconds | null;
}

/**
 * 'refused' covers the server's rejected (with the PC's reason), expired (never collected) and
 * withdrawn (the wait closed first).
 */
export type ReplyState = 'queued' | 'delivered' | 'refused';

/** GET /api/v1/me/replies/:id */
export interface ReplyStatusView {
  reply_id: Uuid;
  session_id: Uuid;
  /** The question this reply answered. */
  wait_event_id: Uuid;
  action: ReplyAction;
  /** Echo of what was sent, kept on the phone only (the cloud wipes it on delivery). */
  text?: string;
  state: ReplyState;
  reason?: RefusalReason;
  /** e.g. the device that answered first, for 'answered_elsewhere'. */
  reason_detail?: string;
  sent_at: UnixSeconds;
  updated_at: UnixSeconds;
}

/** Why a wait the phone was looking at is no longer open. */
export type WaitClosedReason = 'answered_at_desk' | 'answered_elsewhere' | 'timed_out' | 'back_at_desk' | 'session_ended';

export interface SessionDetailView {
  server_time: UnixSeconds;
  session: SessionView;
  pc: PcView;
  wait: WaitSnapshot | null;
  /**
   * Set when a wait closed recently without this phone's reply. The server does not say why a
   * wait closed; only 'answered_elsewhere' can be derived (another device's reply was delivered).
   */
  closed?: { reason: WaitClosedReason; by?: string; at: UnixSeconds };
  last_reply: ReplyStatusView | null;
  /** Set for a browser chat tab: the page shows state and title, and nothing else. */
  browser?: BrowserOrigin;
}

export interface SendReplyInput {
  /** The wait exactly as this screen rendered it. Its digest is signed with the reply. */
  wait: WaitSnapshot;
  pc_device_id: Uuid;
  session_id: Uuid;
  wait_event_id: Uuid;
  action: ReplyAction;
  payload: ReplyPayload;
}

export interface DevicesView {
  pcs: PcView[];
  phones: PhoneView[];
  this_device: ThisDevice | null;
  /** False when this browser lacks WebCrypto or IndexedDB and cannot hold a signing key. */
  can_sign: boolean;
}

/**
 * Notifications on this device, for the Devices page and the Queue prompt:
 *   unavailable        this server has no notification keys set up: nothing to offer
 *   ios_install        iPhone or iPad in a Safari tab: add the app to the Home Screen first
 *   ios_other_browser  iPhone or iPad in Chrome, Edge or Firefox: open the site in Safari first
 *   not_paired         this browser is not a paired device (or it was revoked)
 *   unsupported        this browser cannot show notifications from a website
 *   blocked            the person or the browser said no; only the browser's settings undo that
 *   off                one tap turns them on
 *   on                 this device gets them
 */
export type NotificationState = 'unavailable' | 'ios_install' | 'ios_other_browser' | 'not_paired' | 'unsupported' | 'blocked' | 'off' | 'on';

export interface NotificationsView {
  state: NotificationState;
  /** Which settings to describe when notifications are blocked. */
  platform: 'ios' | 'android' | 'desktop';
}

export type PairLookup =
  | { ok: true; pc: { name: string; platform: Platform; expires_at: UnixSeconds } }
  | { ok: false; reason: 'wrong' | 'expired' | 'used' };

export interface RulesView {
  rules: StandingRule[];
  /** Project slugs seen in your sessions and rules (the server has no project list route). */
  projects: string[];
  limits: { global: number; perProject: number; bodyChars: number };
}

export interface RuleInput {
  rule_id?: Uuid;
  project_slug: string | null;
  body: string;
  enabled: boolean;
}

export interface DecisionView {
  decision_id: Uuid;
  project_slug: string | null;
  scope: DecisionScope;
  status: DecisionStatus;
  summary: string;
  /**
   * 'mcp': proposed by an agent through an MCP token; 'person': written in this app. The server
   * does not say which agent or token, so `label` and `adapter` are unset for now.
   */
  proposed_by: { kind: 'mcp' | 'person'; label?: string; adapter?: AdapterId };
  proposed_at: UnixSeconds;
  decided_at?: UnixSeconds;
  /** SUPERSEDED: the text that replaced it. */
  replaced_by_summary?: string;
}

export type SetupStepId = 'account' | 'install' | 'pair_pc' | 'pair_phone' | 'trust_phone' | 'test_reply';
/** 'waiting': this step needs nothing from the person right now; the PC is about to do it. */
export type SetupStepState = 'done' | 'current' | 'todo' | 'problem' | 'waiting';

export interface SetupStep {
  id: SetupStepId;
  state: SetupStepState;
  /** Plain words for a problem, e.g. "The code expired. Make a new one with dashlamp pair." */
  problem?: string;
  /** Plain words for a 'waiting' step: what is about to happen, and what to do if it does not. */
  note?: string;
}

export interface SetupSummary {
  steps: SetupStep[];
  done: number;
  total: number;
  /** Sessions the cloud has ever heard of. 0 after setup means "restart open sessions". */
  sessions_seen: number;
}

/** A session's conversation as this device could open it. The text lives in memory only. */
export interface ConversationView {
  pc_device_id: Uuid;
  pages: OpenedPage[];
  /** A request for a page is still waiting for the PC. */
  pending: boolean;
  /** Pages the cloud holds that this device could not open. */
  unreadable: number;
  /** Pages and lists left out because the computer confirmed on this device did not sign them. */
  refused: number;
  /** The list of files the session made, opened here; null when there is none this device can read. */
  made: { files: MadeFile[]; more: number; uploaded_at: UnixSeconds } | null;
}

/** This device's notification choices (what the server stores for this phone). */
export interface NotifyPrefs {
  /** Needs you and Failed. */
  level1: boolean;
  /** New results. */
  level2: boolean;
  /** Also notify this phone while at the PC. */
  atDesk: boolean;
  /** Show the question in notifications. */
  showQuestion: boolean;
  quiet: { start: string; end: string; tz: string } | null;
  muted: string[];
  watch: string[];
}

/** paired false: this browser is not a paired phone, so there is nothing to save prefs against. */
export interface NotifyPrefsView {
  paired: boolean;
  prefs: NotifyPrefs;
}

/** What the New session page shows. `folders` is null when this device has no list from that computer. */
export interface StartView {
  paired: boolean;
  computers: { device_id: string; name: string; folders: { id: string; label: string }[] | null }[];
}
