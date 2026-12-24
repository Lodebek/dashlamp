/** The PC's gate: nothing reaches an agent unless verifyReply says ok. */

import { canonicalJson } from './canonical.js';
import { allowedActions, payloadProblem, validateEnvelopeShape } from './envelope.js';
import { verifyCanonical } from './signing.js';
import { capText, sanitizeLine, sanitizeText } from './text.js';
import {
  CAPS,
  MAX_CLOCK_SKEW_SECONDS,
  MAX_REPLY_LIFETIME_SECONDS,
  type PublicKeyJwk,
  type ReplyEnvelope,
  type ReplyRejection,
  type UnixSeconds,
  type VerifyResult,
  type WaitKind,
  type WaitSnapshot,
} from './types.js';
import { isPlainObject, timingSafeEqual } from './util.js';
import { waitDigest } from './digest.js';

/** A phone as this PC's owner trusted it, keyed by device_id. */
export interface TrustedDevice {
  jwk: PublicKeyJwk;
  revoked: boolean;
}

/**
 * An open wait as the companion holds it, keyed by wait_event_id. The text members must be exactly
 * what the PC uploaded for this wait: verifyReply computes waitDigest() over them and compares it
 * with the envelope's wait_digest.
 */
export interface OpenWait {
  session_id: string;
  kind: WaitKind;
  assistant_excerpt: string;
  detail: WaitSnapshot['detail'];
  incomplete: boolean;
}

/** Everything verifyReply needs to know about this PC. Lookups are synchronous and must not have side effects. */
export interface VerifyContext {
  /** This PC's device_id. */
  pcDeviceId: string;
  /** The PC's clock, Unix seconds. */
  now: UnixSeconds;
  /** The trusted phone with this device_id, or undefined if this PC never trusted it. */
  trustedDevices: (deviceId: string) => TrustedDevice | undefined;
  /** True if a reply with this reply_id was ever accepted here. */
  hasSeenReplyId: (id: string) => boolean;
  /** The wait with this wait_event_id if it is open right now. */
  findOpenWait: (waitEventId: string) => OpenWait | undefined;
}

const SIGNED_REPLY_KEYS = ['envelope', 'signature'];

function reject(reason: ReplyRejection, detail: string): VerifyResult {
  return { ok: false, reason, detail };
}

/**
 * Decides whether a signed reply may reach an agent on this PC. Checks, in this order, and
 * reports the first failure: shape and version (`malformed`, `unsupported_version`); device
 * known to this PC (`unknown_device`); device not revoked (`revoked_device`); signature
 * (`bad_signature`); addressed to this PC (`wrong_pc`); lifetime at most 900 s
 * (`lifetime_too_long`), not issued more than 30 s in the future (`not_yet_valid`), not more
 * than 30 s past expiry (`expired`); reply_id not seen before (`replayed`); an open wait with
 * that wait_event_id and session_id (`no_such_wait`); wait_digest equal to waitDigest() of that
 * wait as this PC holds it, so the person approved exactly what this PC uploaded
 * (`display_mismatch`); action allowed for that kind of wait (`action_not_allowed_for_wait`);
 * no `permission_allow` for a wait marked incomplete (`incomplete_request`); payload valid for
 * the action (`payload_invalid`).
 *
 * The envelope is copied through canonical JSON first, so every check after the shape check
 * sees exactly the signed bytes, and the envelope returned on ok is that copy.
 *
 * Pure: it does not record reply_id. Because it awaits the signature check, two concurrent calls
 * with the same reply can both return ok; the caller must record reply_id with an atomic
 * check-and-set (for example `if (seen.has(id)) refuse; seen.add(id)` with no await in between)
 * before acting. Never throws on bad input; only an exception from a ctx callback propagates.
 */
export async function verifyReply(signed: unknown, ctx: VerifyContext): Promise<VerifyResult> {
  // 1. Shape and version.
  if (!isPlainObject(signed)) return reject('malformed', 'not an object');
  const keys = Object.keys(signed).filter((k) => k !== 'proof');
  if (keys.length !== SIGNED_REPLY_KEYS.length || !SIGNED_REPLY_KEYS.every((k) => keys.includes(k))) {
    return reject('malformed', 'expected exactly envelope and signature');
  }
  const signature = signed['signature'];
  if (typeof signature !== 'string') return reject('malformed', 'signature is not a string');
  let canonical: string;
  try {
    canonical = canonicalJson(signed['envelope']);
  } catch {
    return reject('malformed', 'envelope has no canonical form');
  }
  const copy: unknown = JSON.parse(canonical);
  if (!isPlainObject(copy)) return reject('malformed', 'envelope is not an object');
  if (copy['v'] !== 1) {
    return typeof copy['v'] === 'number'
      ? reject('unsupported_version', `version ${copy['v']}`)
      : reject('malformed', 'missing version');
  }
  if (!validateEnvelopeShape(copy)) return reject('malformed', 'envelope shape');
  const env: ReplyEnvelope = copy;

  // 2-3. Device known to this PC, and not revoked.
  const device = ctx.trustedDevices(env.device_id);
  if (!device) return reject('unknown_device', 'device not trusted on this PC');
  if (device.revoked) return reject('revoked_device', 'device was revoked');

  // 4. Signature over the canonical bytes.
  if (!(await verifyCanonical(canonical, signature, device.jwk))) return reject('bad_signature', 'signature');

  // 5. Meant for this PC.
  if (env.pc_device_id !== ctx.pcDeviceId) return reject('wrong_pc', 'addressed to another PC');

  // 6. Time window.
  if (env.expires_at - env.issued_at > MAX_REPLY_LIFETIME_SECONDS) {
    return reject('lifetime_too_long', `lifetime over ${MAX_REPLY_LIFETIME_SECONDS} s`);
  }
  if (env.issued_at > ctx.now + MAX_CLOCK_SKEW_SECONDS) return reject('not_yet_valid', 'issued in the future');
  if (ctx.now > env.expires_at + MAX_CLOCK_SKEW_SECONDS) return reject('expired', 'expired');

  // 7. Not seen before.
  if (ctx.hasSeenReplyId(env.reply_id)) return reject('replayed', 'reply_id already used');

  // 8. An open wait for this session.
  const wait = ctx.findOpenWait(env.wait_event_id);
  if (!wait) return reject('no_such_wait', 'no open wait with that id');
  if (wait.session_id !== env.session_id) return reject('no_such_wait', 'wait belongs to another session');

  // 9. The phone showed exactly what this PC uploaded for that wait.
  let digest: string;
  try {
    digest = await waitDigest({
      wait_event_id: env.wait_event_id,
      session_id: wait.session_id,
      kind: wait.kind,
      assistant_excerpt: wait.assistant_excerpt,
      detail: wait.detail,
      incomplete: wait.incomplete,
    });
  } catch {
    return reject('display_mismatch', 'the wait held here has no canonical form');
  }
  if (!timingSafeEqual(digest, env.wait_digest)) return reject('display_mismatch', 'signed for a different view of this wait');

  // 10. Action allowed for this kind of wait, and never allow a request the phone saw only in part.
  if (!allowedActions(wait.kind).includes(env.action)) {
    return reject('action_not_allowed_for_wait', `${env.action} on a ${wait.kind} wait`);
  }
  if (env.action === 'permission_allow' && wait.incomplete) {
    return reject('incomplete_request', 'the request was cut or partly hidden on the phone; allow it at the desk');
  }

  // 11. Payload valid for the action.
  const problem = payloadProblem(env);
  if (problem !== null) return reject('payload_invalid', problem);

  return { ok: true, envelope: env };
}

/** Letters, marks, digits, spaces and a little punctuation; anything else is dropped from a device name. */
const DEVICE_NAME_DISALLOWED_RE = /[^\p{L}\p{M}\p{N} ._'\u2019-]/gu;

/**
 * The text handed to an agent for a verified `reply`, in the contract's wording. The device name
 * is reduced to one line of letters, digits, spaces and `._'-`, capped at CAPS.deviceName (so a
 * name cannot imitate the framing or smuggle instructions), and falls back to "paired device".
 * The reply text is passed through sanitizeText. Pass the name recorded when the phone was
 * trusted, not one freshly received from the server, which does not sign names.
 */
export function replyTextForAgent(deviceName: string, text: string): string {
  const name = capText(sanitizeLine(sanitizeLine(deviceName).replace(DEVICE_NAME_DISALLOWED_RE, '')), CAPS.deviceName);
  return `Reply from ${name || 'paired device'} (signed on the user's paired device and verified on this computer):\n${sanitizeText(text)}`;
}
