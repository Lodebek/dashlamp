import { beforeAll, describe, expect, it } from 'vitest';
import {
  ConversationReader,
  MAX_CLOCK_SKEW_SECONDS,
  signEnvelope,
  signStart,
  START_FRAME_RE,
  START_LIFETIME_SECONDS,
  START_MAX_CHARS,
  START_PURPOSE,
  startTextForAgent,
  uuid,
  validateStartShape,
  verifyReply,
  verifyStart,
  type StartEnvelope,
  type StartRefusal,
  type VerifyContext,
  type VerifyStartContext,
} from '../src/index.js';
import { makeEnvelope, makePhone, NOW, signRaw, type Phone } from './helpers.js';

const PC = uuid();
const FOLDER = uuid();

let phone: Phone;
let stranger: Phone;

beforeAll(async () => {
  phone = await makePhone();
  stranger = await makePhone();
});

function makeStart(overrides: Partial<StartEnvelope> = {}): StartEnvelope {
  return {
    purpose: START_PURPOSE,
    v: 1,
    request_id: uuid(),
    device_id: phone.deviceId,
    pc_device_id: PC,
    folder_id: FOLDER,
    text: 'Write a haiku about rain.',
    issued_at: NOW - 5,
    expires_at: NOW + 200,
    ...overrides,
  };
}

const ctx = (overrides: Partial<VerifyStartContext> = {}): VerifyStartContext => ({
  pcDeviceId: PC,
  now: NOW,
  trustedDevices: (id) => (id === phone.deviceId ? { jwk: phone.jwk, revoked: false } : undefined),
  hasSeenRequestId: () => false,
  hasFolder: (id) => id === FOLDER,
  ...overrides,
});

const signed = (o: Partial<StartEnvelope> = {}, by: Phone = phone) => signStart(makeStart(o), by.keys.privateKey);

async function reason(x: unknown, c: Partial<VerifyStartContext> = {}): Promise<StartRefusal | 'ok'> {
  const r = await verifyStart(x, ctx(c));
  return r.ok ? 'ok' : r.reason;
}

describe('verifyStart', () => {
  it('accepts a start signed by a trusted device', async () => {
    expect(await reason(await signed())).toBe('ok');
  });

  it('refuses each way a start can be wrong', async () => {
    expect(await reason(await signed({}, stranger))).toBe('bad_signature');
    expect(await reason(await signed({ device_id: stranger.deviceId }, stranger))).toBe('unknown_device');
    expect(await reason(await signed(), { trustedDevices: () => ({ jwk: phone.jwk, revoked: true }) })).toBe('revoked_device');
    expect(await reason(await signed({ pc_device_id: uuid() }))).toBe('wrong_pc');
    expect(await reason(await signed({ folder_id: uuid() }))).toBe('unknown_folder');
    expect(await reason(await signed({ issued_at: NOW - 900, expires_at: NOW - 600 }))).toBe('expired');
    expect(await reason(await signed({ issued_at: NOW + MAX_CLOCK_SKEW_SECONDS + 5, expires_at: NOW + 250 }))).toBe('not_yet_valid');
    expect(await reason(await signed({ expires_at: NOW - 5 + START_LIFETIME_SECONDS + 1 }))).toBe('lifetime_too_long');
    expect(await reason(await signed(), { hasSeenRequestId: () => true })).toBe('replayed');
  });

  it('refuses anything changed after signing', async () => {
    const good = await signed();
    for (const change of [{ text: 'Delete everything.' }, { folder_id: uuid() }, { request_id: uuid() }, { expires_at: NOW + 250 }]) {
      expect(await reason({ ...good, start: { ...good.start, ...change } }, { hasFolder: () => true })).toBe('bad_signature');
    }
  });

  it('refuses missing, extra and empty fields', async () => {
    const good = await signed();
    expect(await reason({ ...good, extra: 1 })).toBe('malformed');
    expect(await reason({ start: { ...good.start, extra: 1 }, signature: good.signature })).toBe('malformed');
    expect(await reason(await signRaw(makeStart(), phone.keys.privateKey))).toBe('malformed');
    expect(await reason(null)).toBe('malformed');
    expect(validateStartShape(makeStart({ text: '   ' }))).toBe(false);
    expect(validateStartShape(makeStart({ text: 'x'.repeat(START_MAX_CHARS + 1) }))).toBe(false);
    expect(validateStartShape(makeStart({ text: 'x'.repeat(START_MAX_CHARS) }))).toBe(true);
  });
});

describe('a start and a reply can never pass as each other', () => {
  const replyCtx = (): VerifyContext => ({
    pcDeviceId: PC,
    now: NOW,
    trustedDevices: () => ({ jwk: phone.jwk, revoked: false }),
    hasSeenReplyId: () => false,
    findOpenWait: () => undefined,
  });

  it('a signed start is not a reply, however it is wrapped', async () => {
    const s = await signed();
    for (const x of [s, { envelope: s.start, signature: s.signature }]) {
      expect(await verifyReply(x, replyCtx())).toMatchObject({ ok: false, reason: 'malformed' });
    }
  });

  it('a signed reply is not a start, however it is wrapped', async () => {
    const envelope = makeEnvelope({ device_id: phone.deviceId, pc_device_id: PC, session_id: uuid(), wait_event_id: uuid() });
    const r = await signEnvelope(envelope, phone.keys.privateKey);
    expect(await reason(r)).toBe('malformed');
    expect(await reason({ start: r.envelope, signature: r.signature })).toBe('malformed');
  });
});

describe('the text the new session is given', () => {
  it('always begins with the fixed line, never with -, / or !', () => {
    for (const words of ['--dangerously-skip-permissions', '/clear', '!rm -rf .', '-p']) {
      const given = startTextForAgent('My phone', 'Desk', words);
      expect(given.startsWith('Message from My phone (signed on that device, checked on Desk):\n')).toBe(true);
      expect(given.endsWith(`\n${words}`)).toBe(true);
    }
  });

  it('a device name cannot break the line', () => {
    const given = startTextForAgent('x):\n--flag "q"', 'PC', 'hi');
    expect(START_FRAME_RE.exec(given)?.[2]).toBe('hi');
    expect(given.split('\n')).toHaveLength(2);
  });

  it('is read back from a transcript as the person’s words from that device', () => {
    const reader = new ConversationReader();
    reader.push(JSON.stringify({ type: 'user', message: { role: 'user', content: startTextForAgent('My phone', 'Desk', 'Do it') }, timestamp: '2026-01-01T00:00:00Z' }));
    expect(reader.turns()).toMatchObject([{ who: 'you', text: 'Do it', via: 'My phone' }]);
  });
});
