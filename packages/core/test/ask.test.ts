import { beforeAll, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  END_PURPOSE,
  SHOW_CODE_PURPOSE,
  signCanonical,
  signEnd,
  signShowCode,
  signStart,
  verifyFileDrop,
  START_PURPOSE,
  verifyEnd,
  verifyReply,
  verifyShowCode,
  verifyStart,
  type EndEnvelope,
  type ShowCodeEnvelope,
  type VerifyAskContext,
} from '../src/index.js';

const NOW = 1_800_000_000;
const PC = '11111111-1111-4111-8111-111111111111';
const PHONE = '22222222-2222-4222-8222-222222222222';
const SESSION = '33333333-3333-4333-8333-333333333333';
const ID = '44444444-4444-4444-8444-444444444444';

let keys: CryptoKeyPair;
let ctx: VerifyAskContext;
beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', keys.publicKey)) as never;
  ctx = { pcDeviceId: PC, now: NOW, trustedDevices: (id) => (id === PHONE ? { jwk, revoked: false } : undefined), hasSeenRequestId: () => false };
});

const base = { v: 1 as const, request_id: ID, device_id: PHONE, pc_device_id: PC, issued_at: NOW };
const end: EndEnvelope = { ...base, purpose: END_PURPOSE, session_id: SESSION, expires_at: NOW + 300 };
const code: ShowCodeEnvelope = { ...base, purpose: SHOW_CODE_PURPOSE, expires_at: NOW + 120 };

describe('asking a PC to end a session, or to show its code', () => {
  it('accepts a signed request from a trusted device', async () => {
    expect(await verifyEnd(await signEnd(end, keys.privateKey), ctx)).toMatchObject({ ok: true, ask: { session_id: SESSION } });
    expect(await verifyShowCode(await signShowCode(code, keys.privateKey), ctx)).toMatchObject({ ok: true });
  });

  it('refuses forged, replayed, expired, misdirected and untrusted requests', async () => {
    const good = await signEnd(end, keys.privateKey);
    const why = async (signed: unknown, over: Partial<VerifyAskContext> = {}) => {
      const r = await verifyEnd(signed, { ...ctx, ...over });
      return r.ok ? 'ok' : r.reason;
    };
    expect(await why({ ...good, end: { ...good.end, session_id: ID } })).toBe('bad_signature');
    expect(await why(good, { hasSeenRequestId: () => true })).toBe('replayed');
    expect(await why(good, { now: NOW + 1000 })).toBe('expired');
    expect(await why(good, { pcDeviceId: ID })).toBe('wrong_pc');
    expect(await why(good, { trustedDevices: () => undefined })).toBe('unknown_device');
    expect(await why(await signEnd({ ...end, expires_at: NOW + 301 }, keys.privateKey))).toBe('lifetime_too_long');
    expect(await why({ ...good, pid: 4 })).toBe('malformed');
    const extra = { ...end, pid: 4 };
    expect(await why({ end: extra, signature: await signCanonical(canonicalJson(extra), keys.privateKey) })).toBe('malformed');
    const long = await signShowCode({ ...code, expires_at: NOW + 121 }, keys.privateKey);
    expect(await verifyShowCode(long, ctx)).toEqual({ ok: false, reason: 'lifetime_too_long' });
  });

  it('never takes one kind of signed message for another', async () => {
    const e = await signEnd(end, keys.privateKey);
    const c = await signShowCode(code, keys.privateKey);
    const startCtx = { ...ctx, hasFolder: () => true };
    const s = await signStart({ ...base, purpose: START_PURPOSE, folder_id: ID, text: 'hello', expires_at: NOW + 300 }, keys.privateKey);
    const bad = async (p: Promise<{ ok: boolean }>) => expect((await p).ok).toBe(false);
    await bad(verifyShowCode(e, ctx));
    await bad(verifyEnd(c, ctx));
    await bad(verifyShowCode({ show_code: e.end, signature: e.signature }, ctx));
    await bad(verifyEnd({ end: c.show_code, signature: c.signature }, ctx));
    await bad(verifyEnd(s, ctx));
    await bad(verifyEnd({ end: s.start, signature: s.signature }, ctx));
    for (const [w, sig] of [[e.end, e.signature], [c.show_code, c.signature]] as const) {
      await bad(verifyStart({ start: w, signature: sig }, startCtx));
      await bad(verifyFileDrop({ drop: w, signature: sig }, {} as never));
      await bad(verifyReply({ envelope: w, signature: sig } as never, {} as never));
    }
  });
});
