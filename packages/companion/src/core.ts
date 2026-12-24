/**
 * Every call the companion makes into @dashlamp/core goes through this file, so the rest of the
 * companion reads one stable surface. Nothing here re-implements verification, scrubbing or the
 * sync block: each function is a thin call into core.
 */
import { homedir } from 'node:os';
import * as core from '@dashlamp/core';
import type {
  DecisionEvent,
  PublicKeyJwk,
  SessionSnapshot,
  StandingRule,
  VerifyResult,
  WaitKind,
  WaitSnapshot,
} from '@dashlamp/core';

export {
  askKind,
  SHOW_CODE_EVERY_SECONDS,
  verifyEnd,
  verifyShowCode,
  detectMadeType,
  CONVERSATION_TURN_CHARS,
  FOLDER_LABEL_CHARS,
  folderListContext,
  MAX_OFFERED_FOLDERS,
  MAX_OPEN_STARTED,
  MAX_STARTS_PER_HOUR,
  plainName,
  sanitizeText,
  START_FRAME_RE,
  startTextForAgent,
  verifyStart,
  fileChunkContext,
  filePartLength,
  filePartsOf,
  MADE_MAX_FILE_BYTES,
  MADE_MAX_LISTED,
  MADE_MAX_OPENABLE_PER_TURN,
  MADE_NAME_CHARS,
  madeListContext,
  MAX_FILE_REQUESTS_PER_SYNC,
  sealBytesFor,
  ConversationReader,
  conversationContext,
  conversationPage,
  MAX_SEAL_RECIPIENTS,
  readingKeyStatementText,
  scrub,
  sealFor,
  verifyCanonical,
} from '@dashlamp/core';
export type { FolderList, ConversationPage, ConversationTurn, FileRequest, MadeFile, MadeList, MadeType, Sealed, SealRecipient } from '@dashlamp/core';
export {
  CAPS,
  LONG_TURN_SECONDS,
  MAX_CLOCK_SKEW_SECONDS,
  MAX_ENABLED_RULES_PER_SCOPE,
  MAX_READ_MARKS_PER_SYNC,
  MAX_REPLY_LIFETIME_SECONDS,
  READ_MARK_MAX_AGE_SECONDS,
  READ_MARK_MAX_PER_MINUTE,
} from '@dashlamp/core';

export interface PhoneForVerify {
  device_id: string;
  name: string;
  jwk: PublicKeyJwk;
  revoked: boolean;
}

/** An open wait, with its text exactly as it was uploaded (verify checks the phone signed over that). */
export interface WaitForVerify {
  wait_event_id: string;
  session_id: string;
  kind: WaitKind;
  assistant_excerpt: string;
  detail: WaitSnapshot['detail'];
  incomplete: boolean;
}

export interface VerifyInput {
  pcDeviceId: string;
  nowSeconds: number;
  phones: PhoneForVerify[];
  hasSeen: (replyId: string) => boolean;
  openWaits: WaitForVerify[];
}

export async function verify(signed: unknown, input: VerifyInput): Promise<VerifyResult> {
  const phones = new Map(input.phones.map((p) => [p.device_id, p]));
  const waits = new Map(input.openWaits.map((w) => [w.wait_event_id, w]));
  return core.verifyReply(signed, {
    pcDeviceId: input.pcDeviceId,
    now: input.nowSeconds,
    trustedDevices: (id) => {
      const p = phones.get(id);
      return p ? { jwk: p.jwk, revoked: p.revoked } : undefined;
    },
    hasSeenReplyId: input.hasSeen,
    findOpenWait: (id) => {
      const w = waits.get(id);
      return w
        ? { session_id: w.session_id, kind: w.kind, assistant_excerpt: w.assistant_excerpt, detail: w.detail, incomplete: w.incomplete }
        : undefined;
    },
  });
}

export function agentText(deviceName: string, text: string): string {
  return core.replyTextForAgent(deviceName, text);
}

/**
 * Matches this user's home folder however it is written: forward or back slashes, doubled
 * backslashes (as inside JSON), any letter case on Windows, and the /c/... and /mnt/c/... forms
 * that Git Bash and WSL use for a Windows drive. Null if the home folder is unknown or
 * too short to replace safely.
 */
function homePattern(home: string, caseInsensitive: boolean): RegExp | null {
  const parts = home.split(/[\\/]+/).filter((p) => p !== '');
  if (parts.length < 2) return null;
  const escaped = parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, (ch) => `\\${ch}`));
  // A Windows drive is also written /c/... (Git Bash) and /mnt/c/... (WSL).
  const drive = /^([A-Za-z]):$/.exec(parts[0]!);
  if (drive) escaped[0] = `(?:${drive[1]}:|/(?:mnt/)?${drive[1]})`;
  const body = escaped.join('[\\\\/]+');
  // The lookahead stops C:/Users/sam from matching inside C:/Users/samantha.
  return new RegExp((home.startsWith('/') ? '/' : '') + body + '(?![\\w-])', caseInsensitive ? 'gi' : 'g');
}

const HOME_RE = homePattern(homedir(), process.platform === 'win32');

/**
 * Replaces the home folder with "~" so the account name in a path such as C:/Users/<name> is
 * not uploaded. Applied to everything that leaves the PC, before scrubbing.
 */
export function shortenHome(text: string, pattern: RegExp | null = HOME_RE): string {
  return pattern ? text.replace(pattern, '~') : text;
}

export { homePattern };

/** Applies `f` to every string value in a plain JSON-like value; keys are left alone. */
function mapStrings<T>(value: T, f: (s: string) => string): T {
  if (typeof value === 'string') return f(value) as T;
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, f)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = mapStrings(v, f);
    return out as T;
  }
  return value;
}

/**
 * Scrub secrets, strip control and invisible characters, cap length (in that order: scrub before
 * capping so a cut cannot leave half a secret). Everything uploaded goes through this.
 */
export function clean(text: string, cap: number): { text: string; redactions: string[] } {
  // Same order as core's own validators: sanitize (so invisible characters cannot split a
  // secret past the scrubber), scrub, then cap.
  const r = core.scrub(shortenHome(core.sanitizeText(text)));
  return { text: core.capText(r.text, cap), redactions: [...new Set(r.redactions)] };
}

/** For text that is stored locally and shown to the user, not uploaded. */
export function tidy(text: string, cap: number): string {
  return core.capText(core.sanitizeText(text), cap);
}

/**
 * One line of text for a terminal or a log: control, bidi and invisible characters removed, every
 * run of whitespace (line breaks included) made one space, capped. Every string that came from the
 * server goes through this before it is printed, so it cannot fake a second line of output.
 */
export function oneLine(text: string, cap: number): string {
  return core.capText(core.sanitizeLine(text), cap);
}

export function asks(lastMessage: string): boolean {
  return core.asksSomething(lastMessage);
}

export function slug(cwd: string): string {
  return core.projectSlugFromPath(cwd);
}

export async function fingerprintOf(jwk: PublicKeyJwk): Promise<string> {
  return core.fingerprint(jwk);
}

/** Strict JWK check from core: exactly { kty, crv, x, y } of a P-256 key, or null. */
export function parseJwk(jwk: unknown): PublicKeyJwk | null {
  return core.parsePublicJwk(jwk);
}

export function isUuid(x: unknown): x is string {
  return core.isUuid(x);
}

export const PRODUCT_NAME = core.PRODUCT.name;

export function newId(): string {
  return core.uuid();
}

/** Core's upload validator: a sanitized, scrubbed, capped copy, or null if the snapshot is invalid. */
export function cleanSession(s: SessionSnapshot): SessionSnapshot | null {
  return core.validateSessionSnapshot(mapStrings(s, (x) => shortenHome(core.sanitizeText(x))));
}

/**
 * Core's upload validator for waits. Question texts and labels can change in cleaning (and option
 * descriptions can be dropped), so answers must be mapped back to the originals by position.
 *
 * Text is sanitized before the home folder is shortened, so an invisible character cannot hide the
 * account name from shortenHome. Sanitizing here would hide that change from the validator's own
 * check, so it is reported through `incomplete`: the result is incomplete if sanitizing, the scrubber
 * or a cap changed any text (shortening the home folder alone does not count).
 */
export function cleanWait(w: WaitSnapshot): WaitSnapshot | null {
  let sanitized = false;
  const pre = mapStrings(w, (x) => {
    const sane = core.sanitizeText(x);
    if (sane !== x) sanitized = true;
    return shortenHome(sane);
  });
  return core.validateWaitSnapshot({ ...pre, incomplete: w.incomplete || sanitized });
}

export interface SyncBlockInput {
  /** Events for this session's project and global ones. */
  events: DecisionEvent[];
  haveEventSeq: number;
  /** Rules that apply to this session's project. */
  rules: StandingRule[];
  shownRuleIds: string[];
}

export interface SyncBlockOutput {
  text: string | null;
  /** The session's new pointer. */
  lastEventSeq: number;
  /** Every rule id this session has now been shown. */
  shownRuleIds: string[];
}

export function syncBlock(input: SyncBlockInput): SyncBlockOutput {
  const r = core.formatSyncBlock({
    events: input.events,
    haveEventSeq: input.haveEventSeq,
    rules: input.rules,
    shownRuleIds: new Set(input.shownRuleIds),
  });
  return {
    text: r.text,
    lastEventSeq: r.newEventSeq,
    shownRuleIds: [...new Set([...input.shownRuleIds, ...r.newlyShownRuleIds])],
  };
}

export const pairing = {
  /** Unformatted 8-character code; this normalized form is what both sides hash for code_hash. */
  code: (): string => core.generatePairingCode(),
  format: (code: string): string => core.formatPairingCode(code),
  pollSecret: (): string => core.generatePollSecret(),
  hash: (s: string): Promise<string> => core.sha256Hex(s),
};
