/** Shape and payload rules for reply envelopes. */

import { isUuid } from './encoding.js';
import {
  MAX_ANSWER_KEY_CHARS,
  MAX_ANSWER_VALUE_CHARS,
  MAX_ANSWERS,
  MAX_REPLY_TEXT_CHARS,
  type ReplyAction,
  type ReplyEnvelope,
  type WaitKind,
} from './types.js';
import { definedKeys, hasOnlyKeys, isNonNegativeInt, isPlainObject } from './util.js';
import { WAIT_DIGEST_RE } from './digest.js';

const ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'v',
  'reply_id',
  'device_id',
  'pc_device_id',
  'session_id',
  'wait_event_id',
  'wait_digest',
  'action',
  'payload',
  'issued_at',
  'expires_at',
]);
const ID_KEYS = ['reply_id', 'device_id', 'pc_device_id', 'session_id', 'wait_event_id'] as const;
const PAYLOAD_KEYS: ReadonlySet<string> = new Set(['text', 'answers']);
const ACTIONS: ReadonlySet<string> = new Set<ReplyAction>([
  'reply',
  'permission_allow',
  'permission_deny',
  'question_answer',
  'release',
]);

const ALLOWED_ACTIONS: Readonly<Record<WaitKind, readonly ReplyAction[]>> = {
  stop: ['reply', 'release'],
  permission: ['permission_allow', 'permission_deny', 'release'],
  question: ['question_answer', 'release'],
};

/** The actions a reply may take for a wait of this kind, per the contract. Unknown kinds get none. Returns a fresh array. */
export function allowedActions(kind: WaitKind): ReplyAction[] {
  return Object.hasOwn(ALLOWED_ACTIONS, kind) ? [...ALLOWED_ACTIONS[kind]] : [];
}

function isAnswersShape(x: unknown): boolean {
  if (!isPlainObject(x)) return false;
  const keys = definedKeys(x);
  if (keys.length > MAX_ANSWERS) return false;
  return keys.every((k) => {
    const v = x[k];
    return (
      k.length > 0 &&
      k.length <= MAX_ANSWER_KEY_CHARS &&
      k !== '__proto__' &&
      typeof v === 'string' &&
      v.length <= MAX_ANSWER_VALUE_CHARS
    );
  });
}

function isPayloadShape(x: unknown): boolean {
  if (!isPlainObject(x) || !hasOnlyKeys(x, PAYLOAD_KEYS)) return false;
  const { text, answers } = x;
  if (text !== undefined && (typeof text !== 'string' || text.length > MAX_REPLY_TEXT_CHARS)) return false;
  return answers === undefined || isAnswersShape(answers);
}

/**
 * Strict structural check of a ReplyEnvelope: a plain object with exactly the eleven known members
 * (members set to undefined count as absent), `v === 1`, every id a canonical lowercase UUID,
 * `wait_digest` 64 lowercase hex characters, a known action, whole non-negative times with
 * `expires_at` after `issued_at`, and a payload holding only `text` (a string of at most MAX_REPLY_TEXT_CHARS) and `answers` (a flat map of
 * at most MAX_ANSWERS non-empty question strings to answer strings, within the length caps).
 * It does not judge whether the payload suits the action; see payloadProblem.
 */
export function validateEnvelopeShape(x: unknown): x is ReplyEnvelope {
  if (!isPlainObject(x)) return false;
  const keys = definedKeys(x);
  if (keys.length !== ENVELOPE_KEYS.size || !keys.every((k) => ENVELOPE_KEYS.has(k))) return false;
  if (x['v'] !== 1) return false;
  if (!ID_KEYS.every((k) => isUuid(x[k]))) return false;
  if (typeof x['wait_digest'] !== 'string' || !WAIT_DIGEST_RE.test(x['wait_digest'])) return false;
  if (typeof x['action'] !== 'string' || !ACTIONS.has(x['action'])) return false;
  const issued = x['issued_at'];
  const expires = x['expires_at'];
  if (!isNonNegativeInt(issued) || !isNonNegativeInt(expires) || expires <= issued) return false;
  return isPayloadShape(x['payload']);
}

/**
 * Checks the payload against the action, for an envelope that already passed
 * validateEnvelopeShape. Returns null when valid, otherwise a short reason:
 * `reply` needs non-blank text and no answers; `permission_deny` may carry text but no answers;
 * `permission_allow` and `release` carry neither; `question_answer` needs at least one answer,
 * none blank, and no text.
 */
export function payloadProblem(envelope: ReplyEnvelope): string | null {
  const { text, answers } = envelope.payload;
  const hasText = text !== undefined;
  const hasAnswers = answers !== undefined;
  switch (envelope.action) {
    case 'reply':
      if (hasAnswers) return 'a reply carries no answers';
      return text !== undefined && text.trim() !== '' ? null : 'a reply needs non-empty text';
    case 'permission_deny':
      return hasAnswers ? 'a permission answer carries no answers' : null;
    case 'permission_allow':
    case 'release':
      return hasText || hasAnswers ? `${envelope.action} carries no text or answers` : null;
    case 'question_answer': {
      if (hasText) return 'a question answer carries no text';
      const values = answers === undefined ? [] : definedKeys(answers).map((k) => answers[k] ?? '');
      if (values.length === 0) return 'a question answer needs at least one answer';
      return values.some((v) => v.trim() === '') ? 'an answer is empty' : null;
    }
  }
}
