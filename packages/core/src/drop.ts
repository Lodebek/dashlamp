/**
 * Adding files from one of the person's devices to a session's folder.
 *
 * The device signs one message naming a PC, a session, the person's note and each file's name,
 * size and SHA-256. The message and the files are sealed to the PC's own key, so the cloud that
 * relays them can read neither a name nor a byte. The PC writes nothing until the signature
 * verifies against a key its owner trusted and every file matches what was signed.
 *
 * The message names its own purpose and travels in its own wrapper (`{ drop, signature }`), so it
 * can never pass as a reply or a start, nor either of those as it.
 */
import { canonicalJson } from './canonical.js';
import { isUuid } from './encoding.js';
import { FILE_CHUNK_BYTES } from './made.js';
import { signCanonical, verifyCanonical } from './signing.js';
import { sanitizeText } from './text.js';
import { MAX_CLOCK_SKEW_SECONDS, MAX_REPLY_TEXT_CHARS, PRODUCT, type PublicKeyJwk, type UnixSeconds, type Uuid } from './types.js';
import { isPlainObject } from './util.js';

export const DROP_PURPOSE = `${PRODUCT.slug}-add-files-v1`;
export const DROP_MESSAGE_PURPOSE = `${PRODUCT.slug}-add-files-message-v1`;
export const DROP_CHUNK_PURPOSE = `${PRODUCT.slug}-add-files-chunk-v1`;
export const DROP_LIFETIME_SECONDS = 900;
export const DROP_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const DROP_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
export const DROP_MAX_FILES = 20;
export const DROP_NOTE_CHARS = MAX_REPLY_TEXT_CHARS;
export const DROP_NAME_CHARS = 180;
/** The folder, inside a session's folder, that added files land in. */
export const DROP_FOLDER = `${PRODUCT.slug}-inbox`;
/** How long a device waits for the PC to take the files before it takes them back. */
export const DROP_UNREACHABLE_AFTER_SECONDS = 30;
/** The most sends one PC is told about in one answer. */
export const MAX_DROP_REQUESTS_PER_SYNC = 5;

export interface DropFileEntry {
  name: string;
  size: number;
  /** Lower-case hex SHA-256 of the file's bytes. */
  sha256: string;
}

export interface FileDrop {
  purpose: typeof DROP_PURPOSE;
  v: 1;
  request_id: Uuid;
  device_id: Uuid;
  pc_device_id: Uuid;
  session_id: Uuid;
  /** The person's words, exactly as signed. May be empty. */
  note: string;
  issued_at: UnixSeconds;
  expires_at: UnixSeconds;
  files: DropFileEntry[];
}

export interface SignedFileDrop {
  drop: FileDrop;
  signature: string;
}

export type DropRefusal =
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
  | 'unknown_session'
  | 'session_closed'
  | 'bad_name'
  | 'too_many_files'
  | 'file_too_large'
  | 'too_much'
  | 'sealed_for_other_keys'
  | 'wrong_files'
  | 'altered'
  | 'wrong_hash'
  | 'folder_unusable'
  | 'write_failed'
  | 'not_unlocked';

export const DROP_REFUSALS: readonly DropRefusal[] = [
  'malformed', 'unsupported_version', 'unknown_device', 'revoked_device', 'bad_signature', 'wrong_pc', 'lifetime_too_long',
  'not_yet_valid', 'expired', 'replayed', 'unknown_session', 'session_closed', 'bad_name', 'too_many_files', 'file_too_large',
  'too_much', 'sealed_for_other_keys', 'wrong_files', 'altered', 'wrong_hash', 'folder_unusable', 'write_failed', 'not_unlocked',
];

/** A send waiting for its PC. */
export interface DropRequest {
  request_id: Uuid;
  session_id: Uuid;
}

const RESERVED_RE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$) *(\..*)?$/i;
/** Files that steer an agent. Anything starting with a dot (.mcp.json, .claude, .git) is refused by rule. */
const STEERING: ReadonlySet<string> = new Set(['claude.md', 'claude.local.md', 'agents.md']);

/**
 * Whether a file may be given this name in a session's folder. A name is one path part: nothing
 * that could name another place, a device, a hidden file or a file that steers the agent.
 */
export function okDropName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.length > DROP_NAME_CHARS) return false;
  // Separators, drive or stream colons, characters Windows cannot hold, control, invisible and direction-changing characters.
  if (/[\\/:<>"|?*]|\p{Cc}|\p{Cf}|\p{Cs}|\u2028|\u2029/u.test(name)) return false;
  if (name.includes('..') || name.startsWith('.')) return false;
  if (name.endsWith('.') || name.endsWith(' ')) return false;
  if (RESERVED_RE.test(name)) return false;
  return !STEERING.has(name.normalize('NFKC').toLowerCase());
}

export type DropLimit = 'too_many_files' | 'file_too_large' | 'too_much';

/** The same limits, checked on the device before sending, on the server, and again on the PC. */
export function dropLimitProblem(sizes: readonly number[]): { reason: DropLimit; file?: number } | null {
  if (sizes.length > DROP_MAX_FILES) return { reason: 'too_many_files' };
  const big = sizes.findIndex((s) => s > DROP_MAX_FILE_BYTES);
  if (big >= 0) return { reason: 'file_too_large', file: big };
  if (sizes.reduce((n, s) => n + s, 0) > DROP_MAX_TOTAL_BYTES) return { reason: 'too_much' };
  return null;
}

const KEYS = ['purpose', 'v', 'request_id', 'device_id', 'pc_device_id', 'session_id', 'note', 'issued_at', 'expires_at', 'files'];
const exactly = (x: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** The shape of a message: exactly these fields, each of the right kind. Names and limits are judged separately. */
export function validateDropShape(x: unknown): x is FileDrop {
  if (!isPlainObject(x) || !exactly(x, KEYS)) return false;
  const files = x['files'];
  return (
    x['purpose'] === DROP_PURPOSE &&
    x['v'] === 1 &&
    isUuid(x['request_id']) &&
    isUuid(x['device_id']) &&
    isUuid(x['pc_device_id']) &&
    isUuid(x['session_id']) &&
    typeof x['note'] === 'string' &&
    x['note'].length <= DROP_NOTE_CHARS &&
    count(x['issued_at']) &&
    count(x['expires_at']) &&
    Array.isArray(files) &&
    files.length >= 1 &&
    files.length <= 200 &&
    files.every(
      (f) => isPlainObject(f) && exactly(f, ['name', 'size', 'sha256']) && typeof f['name'] === 'string' && count(f['size']) && typeof f['sha256'] === 'string' && /^[0-9a-f]{64}$/.test(f['sha256']),
    )
  );
}

export async function signFileDrop(drop: FileDrop, privateKey: CryptoKey): Promise<SignedFileDrop> {
  if (!validateDropShape(drop)) throw new TypeError('signFileDrop: the message is malformed');
  const canonical = canonicalJson(drop);
  return { drop: JSON.parse(canonical) as FileDrop, signature: await signCanonical(canonical, privateKey) };
}

export interface VerifyDropContext {
  pcDeviceId: string;
  now: UnixSeconds;
  trustedDevices: (deviceId: string) => { jwk: PublicKeyJwk; revoked: boolean } | undefined;
  hasSeenRequestId: (id: string) => boolean;
  /** Whether this PC has the session, and whether it can still be told anything. */
  session: (sessionId: string) => 'open' | 'closed' | undefined;
}

export type VerifyDropResult = { ok: true; drop: FileDrop } | { ok: false; reason: DropRefusal; file?: number };

/**
 * The PC's gate for added files: shape, known and unrevoked device, signature, this PC, a time
 * window of at most DROP_LIFETIME_SECONDS, not seen before, a session of this PC that is open, and
 * every name and limit. Pure, as verifyReply is; nothing may be written before it says yes.
 */
export async function verifyFileDrop(signed: unknown, ctx: VerifyDropContext): Promise<VerifyDropResult> {
  const no = (reason: DropRefusal, file?: number): VerifyDropResult => ({ ok: false, reason, ...(file === undefined ? {} : { file }) });
  if (!isPlainObject(signed) || !exactly(signed, 'proof' in signed ? ['drop', 'signature', 'proof'] : ['drop', 'signature'])) return no('malformed');
  const signature = signed['signature'];
  if (typeof signature !== 'string') return no('malformed');
  let canonical: string;
  try {
    canonical = canonicalJson(signed['drop']);
  } catch {
    return no('malformed');
  }
  const copy: unknown = JSON.parse(canonical);
  if (!isPlainObject(copy) || copy['purpose'] !== DROP_PURPOSE) return no('malformed');
  if (copy['v'] !== 1) return no(typeof copy['v'] === 'number' ? 'unsupported_version' : 'malformed');
  if (!validateDropShape(copy)) return no('malformed');
  const device = ctx.trustedDevices(copy.device_id);
  if (!device) return no('unknown_device');
  if (device.revoked) return no('revoked_device');
  if (!(await verifyCanonical(canonical, signature, device.jwk))) return no('bad_signature');
  if (copy.pc_device_id !== ctx.pcDeviceId) return no('wrong_pc');
  if (copy.expires_at - copy.issued_at > DROP_LIFETIME_SECONDS) return no('lifetime_too_long');
  if (copy.issued_at > ctx.now + MAX_CLOCK_SKEW_SECONDS) return no('not_yet_valid');
  if (ctx.now > copy.expires_at + MAX_CLOCK_SKEW_SECONDS) return no('expired');
  if (ctx.hasSeenRequestId(copy.request_id)) return no('replayed');
  const session = ctx.session(copy.session_id);
  if (session === undefined) return no('unknown_session');
  if (session === 'closed') return no('session_closed');
  const limit = dropLimitProblem(copy.files.map((f) => f.size));
  if (limit) return no(limit.reason, limit.file);
  const bad = copy.files.findIndex((f) => !okDropName(f.name));
  if (bad >= 0) return no('bad_name', bad);
  return { ok: true, drop: copy };
}

/** What the sealed message is bound to. */
export function dropMessageContext(c: { pc_device_id: string; session_id: string; request_id: string }): string {
  return canonicalJson({ purpose: DROP_MESSAGE_PURPOSE, pc_device_id: c.pc_device_id, session_id: c.session_id, request_id: c.request_id });
}

/** What a chunk is: which send, which file of it, which place, out of how many, and how long that file is. */
export function dropChunkContext(c: { pc_device_id: string; session_id: string; request_id: string; file: number; part: number; parts: number; size: number }): string {
  return canonicalJson({
    purpose: DROP_CHUNK_PURPOSE,
    pc_device_id: c.pc_device_id,
    session_id: c.session_id,
    request_id: c.request_id,
    file: c.file,
    part: c.part,
    parts: c.parts,
    size: c.size,
  });
}

/** The plain bytes of chunk `part` of a file. */
export const dropPartBytes = <T extends Uint8Array>(bytes: T, part: number): T => bytes.subarray(part * FILE_CHUNK_BYTES, (part + 1) * FILE_CHUNK_BYTES) as T;

/** A size in the words people use. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What the session is told, under the usual framing line: where each file is, then the person's note. */
export function filesAddedText(files: readonly { path: string; size: number }[], note: string): string {
  const words = sanitizeText(note).trim();
  return ['Files added to your working folder:', ...files.map((f) => `- ${f.path} (${sizeWords(f.size)})`), ...(words ? ['', words] : [])].join('\n');
}
