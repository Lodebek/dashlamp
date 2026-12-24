/**
 * Two small things a trusted device may ask a PC to do: end a session that a device started, and
 * show the PC's code on its own screen. Each is signed with its own purpose string and travels in
 * its own wrapper (`{ end, signature }`, `{ show_code, signature }`), so neither can pass as the
 * other, as a reply, as a start or as a file message, and the reverse. Neither names a process: an
 * end names a session, and the PC looks up what it launched itself.
 */
import { canonicalJson } from './canonical.js';
import { isUuid } from './encoding.js';
import { signCanonical, verifyCanonical } from './signing.js';
import { MAX_CLOCK_SKEW_SECONDS, PRODUCT, type PublicKeyJwk, type UnixSeconds, type Uuid } from './types.js';
import { isPlainObject } from './util.js';

export const END_PURPOSE = `${PRODUCT.slug}-end-session-v1`;
export const SHOW_CODE_PURPOSE = `${PRODUCT.slug}-show-code-v1`;
export const END_LIFETIME_SECONDS = 300;
export const SHOW_CODE_LIFETIME_SECONDS = 120;
/** A PC shows its code at most this often for one device. */
export const SHOW_CODE_EVERY_SECONDS = 120;

interface AskBase {
  v: 1;
  request_id: Uuid;
  device_id: Uuid;
  pc_device_id: Uuid;
  issued_at: UnixSeconds;
  expires_at: UnixSeconds;
}
export interface EndEnvelope extends AskBase {
  purpose: typeof END_PURPOSE;
  session_id: Uuid;
}
export interface ShowCodeEnvelope extends AskBase {
  purpose: typeof SHOW_CODE_PURPOSE;
}
export interface SignedEnd {
  end: EndEnvelope;
  signature: string;
}
export interface SignedShowCode {
  show_code: ShowCodeEnvelope;
  signature: string;
}
export type SignedAsk = SignedEnd | SignedShowCode;
export type AskKind = 'end' | 'show_code';

export type AskRefusal =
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
  | 'not_ours'
  | 'end_failed'
  | 'no_window'
  | 'too_soon'
  | 'not_unlocked';

export const ASK_REFUSALS: readonly AskRefusal[] = [
  'malformed', 'unsupported_version', 'unknown_device', 'revoked_device', 'bad_signature', 'wrong_pc', 'lifetime_too_long',
  'not_yet_valid', 'expired', 'replayed', 'not_ours', 'end_failed', 'no_window', 'too_soon', 'not_unlocked',
];

/** The PC's answer to one of these. */
export interface AskAck {
  request_id: Uuid;
  result: 'done' | 'refused';
  reason?: AskRefusal;
}

const BASE_KEYS = ['purpose', 'v', 'request_id', 'device_id', 'pc_device_id', 'issued_at', 'expires_at'];
const SPEC = {
  end: { purpose: END_PURPOSE, keys: [...BASE_KEYS, 'session_id'], lifetime: END_LIFETIME_SECONDS },
  show_code: { purpose: SHOW_CODE_PURPOSE, keys: BASE_KEYS, lifetime: SHOW_CODE_LIFETIME_SECONDS },
} as const;

function validShape(kind: AskKind, x: unknown): boolean {
  if (!isPlainObject(x)) return false;
  const spec = SPEC[kind];
  const keys = Object.keys(x);
  if (keys.length !== spec.keys.length || !spec.keys.every((k) => keys.includes(k))) return false;
  const time = (v: unknown): boolean => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  return (
    x['purpose'] === spec.purpose &&
    x['v'] === 1 &&
    isUuid(x['request_id']) &&
    isUuid(x['device_id']) &&
    isUuid(x['pc_device_id']) &&
    (kind !== 'end' || isUuid(x['session_id'])) &&
    time(x['issued_at']) &&
    time(x['expires_at'])
  );
}

/** Which of the two a wrapper claims to be, judged by its two field names; null when neither. */
export function askKind(signed: unknown): AskKind | null {
  if (!isPlainObject(signed)) return null;
  const keys = Object.keys(signed).filter((k) => k !== 'proof');
  if (keys.length !== 2 || !keys.includes('signature') || typeof signed['signature'] !== 'string') return null;
  return keys.includes('end') ? 'end' : keys.includes('show_code') ? 'show_code' : null;
}

export function askEnvelope(signed: SignedAsk): EndEnvelope | ShowCodeEnvelope {
  return 'end' in signed ? signed.end : signed.show_code;
}

export const validateEndShape = (x: unknown): x is EndEnvelope => validShape('end', x);
export const validateShowCodeShape = (x: unknown): x is ShowCodeEnvelope => validShape('show_code', x);

async function sign<T>(kind: AskKind, envelope: T, privateKey: CryptoKey): Promise<{ envelope: T; signature: string }> {
  if (!validShape(kind, envelope)) throw new TypeError('the request is malformed');
  const canonical = canonicalJson(envelope);
  return { envelope: JSON.parse(canonical) as T, signature: await signCanonical(canonical, privateKey) };
}

export async function signEnd(end: EndEnvelope, privateKey: CryptoKey): Promise<SignedEnd> {
  const s = await sign('end', end, privateKey);
  return { end: s.envelope, signature: s.signature };
}

export async function signShowCode(showCode: ShowCodeEnvelope, privateKey: CryptoKey): Promise<SignedShowCode> {
  const s = await sign('show_code', showCode, privateKey);
  return { show_code: s.envelope, signature: s.signature };
}

export interface VerifyAskContext {
  pcDeviceId: string;
  now: UnixSeconds;
  trustedDevices: (deviceId: string) => { jwk: PublicKeyJwk; revoked: boolean } | undefined;
  hasSeenRequestId: (id: string) => boolean;
}

export type VerifyAskResult<T> = { ok: true; ask: T } | { ok: false; reason: AskRefusal };

async function verify<T extends AskBase>(kind: AskKind, signed: unknown, ctx: VerifyAskContext): Promise<VerifyAskResult<T>> {
  const no = (reason: AskRefusal): VerifyAskResult<T> => ({ ok: false, reason });
  if (askKind(signed) !== kind) return no('malformed');
  const wrapper = signed as Record<string, unknown>;
  let canonical: string;
  try {
    canonical = canonicalJson(wrapper[kind]);
  } catch {
    return no('malformed');
  }
  const copy: unknown = JSON.parse(canonical);
  if (!isPlainObject(copy) || copy['purpose'] !== SPEC[kind].purpose) return no('malformed');
  if (copy['v'] !== 1) return no(typeof copy['v'] === 'number' ? 'unsupported_version' : 'malformed');
  if (!validShape(kind, copy)) return no('malformed');
  const ask = copy as unknown as T;
  const device = ctx.trustedDevices(ask.device_id);
  if (!device) return no('unknown_device');
  if (device.revoked) return no('revoked_device');
  if (!(await verifyCanonical(canonical, wrapper['signature'] as string, device.jwk))) return no('bad_signature');
  if (ask.pc_device_id !== ctx.pcDeviceId) return no('wrong_pc');
  if (ask.expires_at - ask.issued_at > SPEC[kind].lifetime) return no('lifetime_too_long');
  if (ask.issued_at > ctx.now + MAX_CLOCK_SKEW_SECONDS) return no('not_yet_valid');
  if (ctx.now > ask.expires_at + MAX_CLOCK_SKEW_SECONDS) return no('expired');
  if (ctx.hasSeenRequestId(ask.request_id)) return no('replayed');
  return { ok: true, ask };
}

/** The PC's gate. As with starts, the caller records the request id before acting. */
export const verifyEnd = (signed: unknown, ctx: VerifyAskContext) => verify<EndEnvelope>('end', signed, ctx);
export const verifyShowCode = (signed: unknown, ctx: VerifyAskContext) => verify<ShowCodeEnvelope>('show_code', signed, ctx);
