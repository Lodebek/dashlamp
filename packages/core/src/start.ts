/**
 * Starting a new session from one of the person's devices.
 *
 * A device signs a "start": which PC, which of the folders that PC offers (by id, never by path)
 * and the person's words. The cloud relays it; the PC checks it against keys its owner trusted and
 * only then opens a session. A start names its own purpose and travels in its own wrapper
 * (`{ start, signature }`, a reply is `{ envelope, signature }`), so neither can pass as the other:
 * each verifier requires exactly its own set of fields, and the signed bytes differ.
 */
import { canonicalJson } from './canonical.js';
import { isUuid } from './encoding.js';
import { startTextContext } from './pckeys.js';
import { validateSealedShape, type Sealed } from './seal.js';
import { signCanonical, verifyCanonical } from './signing.js';
import { capText, sanitizeLine, sanitizeText } from './text.js';
import { CAPS, MAX_CLOCK_SKEW_SECONDS, PRODUCT, type PublicKeyJwk, type UnixSeconds, type Uuid } from './types.js';
import { isPlainObject } from './util.js';

export const START_PURPOSE = `${PRODUCT.slug}-start-v1`;
/** A PC that was asleep must not start work hours later. */
export const START_LIFETIME_SECONDS = 300;
export const START_MAX_CHARS = 4000;
/** Per PC. */
export const MAX_STARTS_PER_HOUR = 6;
/** Sessions started from a device that are still open, per PC. */
export const MAX_OPEN_STARTED = 5;
/** The most folders one PC offers. */
export const MAX_OFFERED_FOLDERS = 50;
export const FOLDER_LABEL_CHARS = 60;

export interface StartEnvelope {
  purpose: typeof START_PURPOSE;
  /** 2: the words are sealed to the PC in `sealed_text` (a device that has pinned the PC's keys). */
  v: 1 | 2;
  request_id: Uuid;
  device_id: Uuid;
  pc_device_id: Uuid;
  folder_id: Uuid;
  /** The person's words, exactly as signed. Empty when v is 2: the signature then covers `sealed_text`. */
  text: string;
  sealed_text?: Sealed;
  issued_at: UnixSeconds;
  expires_at: UnixSeconds;
}

export interface SignedStart {
  start: StartEnvelope;
  signature: string;
}

export type StartRefusal =
  | 'malformed'
  | 'unsupported_version'
  | 'unknown_device'
  | 'revoked_device'
  | 'bad_signature'
  | 'wrong_pc'
  | 'lifetime_too_long'
  | 'not_yet_valid'
  | 'expired'
  | 'replayed'
  | 'unknown_folder'
  | 'folder_changed'
  | 'hourly_limit'
  | 'open_limit'
  | 'needs_tmux'
  | 'no_claude'
  | 'not_set_up'
  | 'launch_failed'
  | 'sealed_for_other_keys'
  | 'not_unlocked';

export const START_REFUSALS: readonly StartRefusal[] = [
  'malformed', 'unsupported_version', 'unknown_device', 'revoked_device', 'bad_signature', 'wrong_pc', 'lifetime_too_long',
  'not_yet_valid', 'expired', 'replayed', 'unknown_folder', 'folder_changed', 'hourly_limit', 'open_limit', 'needs_tmux',
  'no_claude', 'not_set_up', 'launch_failed', 'sealed_for_other_keys', 'not_unlocked',
];
/** The longest sealed words accepted: START_MAX_CHARS of any language, sealed. */
export const START_SEALED_MAX_CT_CHARS = 26_000;

/** The PC's answer to one start. */
export interface StartAck {
  request_id: Uuid;
  result: 'started' | 'refused';
  reason?: StartRefusal;
  /** The new session, when started. */
  session_id?: Uuid;
}

const KEYS = ['purpose', 'v', 'request_id', 'device_id', 'pc_device_id', 'folder_id', 'text', 'issued_at', 'expires_at'];

/** True when `x` has exactly the fields of a start, each of the right kind. */
export function validateStartShape(x: unknown): x is StartEnvelope {
  if (!isPlainObject(x)) return false;
  const keys = Object.keys(x);
  const expected = x['v'] === 2 ? [...KEYS, 'sealed_text'] : KEYS;
  if (keys.length !== expected.length || !expected.every((k) => keys.includes(k))) return false;
  const words =
    x['v'] === 1
      ? typeof x['text'] === 'string' && x['text'].length <= START_MAX_CHARS && sanitizeText(x['text']).trim() !== ''
      : x['v'] === 2 && x['text'] === '' && validateSealedShape(x['sealed_text']) && x['sealed_text'].ct.length <= START_SEALED_MAX_CT_CHARS;
  const time = (v: unknown): boolean => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  return (
    x['purpose'] === START_PURPOSE &&
    words &&
    isUuid(x['request_id']) &&
    isUuid(x['device_id']) &&
    isUuid(x['pc_device_id']) &&
    isUuid(x['folder_id']) &&
    time(x['issued_at']) &&
    time(x['expires_at'])
  );
}

export async function signStart(start: StartEnvelope, privateKey: CryptoKey): Promise<SignedStart> {
  if (!validateStartShape(start)) throw new TypeError('signStart: the start is malformed');
  const canonical = canonicalJson(start);
  return { start: JSON.parse(canonical) as StartEnvelope, signature: await signCanonical(canonical, privateKey) };
}

export interface VerifyStartContext {
  pcDeviceId: string;
  now: UnixSeconds;
  trustedDevices: (deviceId: string) => { jwk: PublicKeyJwk; revoked: boolean } | undefined;
  hasSeenRequestId: (id: string) => boolean;
  /** True if this PC offers a folder with this id. */
  hasFolder: (folderId: string) => boolean;
  /** Opens sealed words with this PC's own key; throws when it cannot. */
  openText?: (sealed: Sealed, context: string) => Promise<string>;
}

export type VerifyStartResult = { ok: true; start: StartEnvelope } | { ok: false; reason: StartRefusal };

/**
 * The PC's gate for a start: shape, known and unrevoked device, signature, this PC, time window of
 * at most START_LIFETIME_SECONDS, not seen before, a folder this PC offers. Pure, as verifyReply is:
 * the caller records the request id atomically before acting.
 */
export async function verifyStart(signed: unknown, ctx: VerifyStartContext): Promise<VerifyStartResult> {
  const no = (reason: StartRefusal): VerifyStartResult => ({ ok: false, reason });
  if (!isPlainObject(signed)) return no('malformed');
  const keys = Object.keys(signed).filter((k) => k !== 'proof');
  if (keys.length !== 2 || !keys.includes('start') || !keys.includes('signature')) return no('malformed');
  const signature = signed['signature'];
  if (typeof signature !== 'string') return no('malformed');
  let canonical: string;
  try {
    canonical = canonicalJson(signed['start']);
  } catch {
    return no('malformed');
  }
  const copy: unknown = JSON.parse(canonical);
  if (!isPlainObject(copy) || copy['purpose'] !== START_PURPOSE) return no('malformed');
  if (copy['v'] !== 1 && copy['v'] !== 2) return no(typeof copy['v'] === 'number' ? 'unsupported_version' : 'malformed');
  if (!validateStartShape(copy)) return no('malformed');
  const device = ctx.trustedDevices(copy.device_id);
  if (!device) return no('unknown_device');
  if (device.revoked) return no('revoked_device');
  if (!(await verifyCanonical(canonical, signature, device.jwk))) return no('bad_signature');
  if (copy.pc_device_id !== ctx.pcDeviceId) return no('wrong_pc');
  if (copy.expires_at - copy.issued_at > START_LIFETIME_SECONDS) return no('lifetime_too_long');
  if (copy.issued_at > ctx.now + MAX_CLOCK_SKEW_SECONDS) return no('not_yet_valid');
  if (ctx.now > copy.expires_at + MAX_CLOCK_SKEW_SECONDS) return no('expired');
  if (ctx.hasSeenRequestId(copy.request_id)) return no('replayed');
  if (!ctx.hasFolder(copy.folder_id)) return no('unknown_folder');
  if (copy.v !== 2) return { ok: true, start: copy };
  let text: string;
  try {
    if (!ctx.openText) return no('sealed_for_other_keys');
    text = await ctx.openText(copy.sealed_text!, startTextContext(copy));
  } catch {
    return no('sealed_for_other_keys');
  }
  if (text.length > START_MAX_CHARS || sanitizeText(text).trim() === '') return no('malformed');
  return { ok: true, start: { ...copy, text } };
}

const NAME_DISALLOWED_RE = /[^\p{L}\p{M}\p{N} ._'\u2019-]/gu;

/** A device or PC name as it may appear in the framing line, a window title or a notification. */
export function plainName(name: string, fallback: string): string {
  return capText(sanitizeLine(sanitizeLine(name).replace(NAME_DISALLOWED_RE, '')), CAPS.deviceName) || fallback;
}

/** The first line of every text a device-started session is given. */
export function startFrameLine(deviceName: string, pcName: string): string {
  return `Message from ${plainName(deviceName, 'paired device')} (signed on that device, checked on ${plainName(pcName, 'this computer')}):`;
}

/** What the new session is given: the fixed line, then the person's words. It can never begin with `-`, `/` or `!`. */
export function startTextForAgent(deviceName: string, pcName: string, text: string): string {
  return `${startFrameLine(deviceName, pcName)}\n${sanitizeText(text)}`;
}

/** Recognises that framing in a transcript; group 1 is the device name, group 2 the words. */
export const START_FRAME_RE = /^Message from ([^\n(]{1,80}?) \(signed on that device, checked on [^\n)]{1,80}\):\n([\s\S]*)$/;

// ---------------------------------------------------------------------------
// The offered folders, as a PC publishes them to its trusted devices (sealed).
// ---------------------------------------------------------------------------

export const FOLDER_LIST_PURPOSE = `${PRODUCT.slug}-folder-list-v1`;

export interface OfferedFolderEntry {
  id: Uuid;
  /** The folder's own name. Never a path. */
  label: string;
}

export interface FolderList {
  v: 1;
  folders: OfferedFolderEntry[];
}

export function folderListContext(x: { pc_device_id: string }): string {
  return canonicalJson({ purpose: FOLDER_LIST_PURPOSE, pc_device_id: x.pc_device_id });
}

export function isFolderList(x: unknown): x is FolderList {
  if (!isPlainObject(x) || x['v'] !== 1 || !Array.isArray(x['folders']) || x['folders'].length > MAX_OFFERED_FOLDERS) return false;
  return x['folders'].every((f) => isPlainObject(f) && isUuid(f['id']) && typeof f['label'] === 'string' && f['label'].length > 0 && f['label'].length <= 80);
}
