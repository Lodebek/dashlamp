import { describe, expect, it } from 'vitest';
import {
  allowedActions,
  MAX_ANSWER_KEY_CHARS,
  MAX_ANSWER_VALUE_CHARS,
  MAX_ANSWERS,
  MAX_REPLY_TEXT_CHARS,
  payloadProblem,
  uuid,
  validateEnvelopeShape,
  type ReplyAction,
  type ReplyEnvelope,
  type WaitKind,
} from '../src/index.js';
import { makeEnvelope } from './helpers.js';

const ids = { device_id: uuid(), pc_device_id: uuid(), session_id: uuid(), wait_event_id: uuid() };
const valid = (overrides: Partial<ReplyEnvelope> = {}): Record<string, unknown> => ({ ...makeEnvelope(ids, overrides) });
const ENVELOPE_KEYS = ['v', 'reply_id', 'device_id', 'pc_device_id', 'session_id', 'wait_event_id', 'wait_digest', 'action', 'payload', 'issued_at', 'expires_at'];

describe('validateEnvelopeShape', () => {
  it('accepts a well-formed envelope', () => {
    expect(validateEnvelopeShape(valid())).toBe(true);
  });

  it.each(ENVELOPE_KEYS)('rejects an envelope missing %s', (key) => {
    const env = valid();
    delete env[key];
    expect(validateEnvelopeShape(env)).toBe(false);
  });

  it('rejects an extra member, but treats an undefined member as absent', () => {
    expect(validateEnvelopeShape({ ...valid(), note: 'hi' })).toBe(false);
    expect(validateEnvelopeShape({ ...valid(), note: undefined })).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['version 2', { v: 2 }],
    ['version as a string', { v: '1' }],
    ['an uppercase reply_id', { reply_id: uuid().toUpperCase() }],
    ['a non-UUID session_id', { session_id: 'session-1' }],
    ['a numeric device_id', { device_id: 7 }],
    ['an unknown action', { action: 'execute' }],
    ['an uppercase wait_digest', { wait_digest: 'AB'.repeat(32) }],
    ['a short wait_digest', { wait_digest: 'ab'.repeat(31) }],
    ['a wait_digest that is not hex', { wait_digest: 'zz'.repeat(32) }],
    ['a numeric wait_digest', { wait_digest: 7 }],
    ['a fractional issued_at', { issued_at: 1.5 }],
    ['a negative issued_at', { issued_at: -1 }],
    ['issued_at as a string', { issued_at: '1800000000' }],
    ['expires_at equal to issued_at', { expires_at: 1_800_000_000 - 5 }],
    ['expires_at before issued_at', { expires_at: 1 }],
    ['a payload that is an array', { payload: [] }],
    ['a payload with an extra member', { payload: { text: 'x', run: 'rm -rf /' } }],
    ['text that is not a string', { payload: { text: 5 } }],
    ['text over the cap', { payload: { text: 'x'.repeat(MAX_REPLY_TEXT_CHARS + 1) } }],
    ['answers that is an array', { payload: { answers: ['a'] } }],
    ['answers with a nested value', { payload: { answers: { q: { a: 'b' } } } }],
    ['answers with a number value', { payload: { answers: { q: 1 } } }],
    ['too many answers', { payload: { answers: Object.fromEntries(Array.from({ length: MAX_ANSWERS + 1 }, (_, i) => [`q${i}`, 'a'])) } }],
    ['an empty question key', { payload: { answers: { '': 'a' } } }],
    ['a question key over the cap', { payload: { answers: { ['q'.repeat(MAX_ANSWER_KEY_CHARS + 1)]: 'a' } } }],
    ['an answer over the cap', { payload: { answers: { q: 'a'.repeat(MAX_ANSWER_VALUE_CHARS + 1) } } }],
  ])('rejects %s', (_label, change) => {
    expect(validateEnvelopeShape({ ...valid(), ...change })).toBe(false);
  });

  it('accepts text exactly at the cap and answers exactly at their caps', () => {
    expect(validateEnvelopeShape(valid({ payload: { text: 'x'.repeat(MAX_REPLY_TEXT_CHARS) } }))).toBe(true);
    const answers = Object.fromEntries(
      Array.from({ length: MAX_ANSWERS }, (_, i) => [`${i}`.padEnd(MAX_ANSWER_KEY_CHARS, 'q'), 'a'.repeat(MAX_ANSWER_VALUE_CHARS)]),
    );
    expect(validateEnvelopeShape(valid({ action: 'question_answer', payload: { answers } }))).toBe(true);
  });

  it('rejects a __proto__ answer key, as JSON.parse would create it', () => {
    const payload = JSON.parse('{"answers":{"__proto__":"x"}}') as { answers: object };
    expect(Object.keys(payload.answers)).toEqual(['__proto__']);
    expect(validateEnvelopeShape({ ...valid({ action: 'question_answer' }), payload })).toBe(false);
  });

  it('rejects things that are not plain objects', () => {
    class Envelope {
      constructor(public v = 1) {}
    }
    expect(validateEnvelopeShape(null)).toBe(false);
    expect(validateEnvelopeShape([valid()])).toBe(false);
    expect(validateEnvelopeShape(new Envelope())).toBe(false);
    expect(validateEnvelopeShape(Object.assign(Object.create({ inherited: true }) as object, valid()))).toBe(false);
    expect(validateEnvelopeShape({ ...valid(), payload: new Map() })).toBe(false);
  });
});

describe('allowedActions', () => {
  it('matches the contract table', () => {
    expect(allowedActions('stop')).toEqual(['reply', 'release']);
    expect(allowedActions('permission')).toEqual(['permission_allow', 'permission_deny', 'release']);
    expect(allowedActions('question')).toEqual(['question_answer', 'release']);
  });

  it('returns a fresh array each time', () => {
    const first = allowedActions('stop');
    first.push('permission_allow');
    expect(allowedActions('stop')).toEqual(['reply', 'release']);
  });

  it('allows nothing for an unknown kind', () => {
    expect(allowedActions('shell' as WaitKind)).toEqual([]);
    expect(allowedActions('toString' as WaitKind)).toEqual([]);
  });
});

describe('payloadProblem', () => {
  const env = (action: ReplyAction, payload: ReplyEnvelope['payload']) => makeEnvelope(ids, { action, payload });

  it.each<[ReplyAction, ReplyEnvelope['payload']]>([
    ['reply', { text: 'go on' }],
    ['permission_deny', {}],
    ['permission_deny', { text: 'not that file' }],
    ['permission_deny', { text: '' }],
    ['permission_allow', {}],
    ['release', {}],
    ['question_answer', { answers: { 'Which database?': 'PostgreSQL' } }],
  ])('accepts %s with %j', (action, payload) => {
    expect(payloadProblem(env(action, payload))).toBeNull();
  });

  it.each<[ReplyAction, ReplyEnvelope['payload']]>([
    ['reply', {}],
    ['reply', { text: '' }],
    ['reply', { text: ' \n\t ' }],
    ['reply', { text: 'ok', answers: { q: 'a' } }],
    ['permission_deny', { answers: { q: 'a' } }],
    ['permission_allow', { text: 'sure' }],
    ['permission_allow', { text: '' }],
    ['permission_allow', { answers: {} }],
    ['release', { text: 'later' }],
    ['release', { answers: {} }],
    ['question_answer', {}],
    ['question_answer', { answers: {} }],
    ['question_answer', { answers: { q: '  ' } }],
    ['question_answer', { answers: { q: 'a' }, text: 'also this' }],
  ])('rejects %s with %j', (action, payload) => {
    expect(payloadProblem(env(action, payload))).toEqual(expect.any(String));
  });
});
