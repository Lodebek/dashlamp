/** The computer's keys on this device: what an unconfirmed device still does, and what a confirmed one refuses. */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  conversationContext,
  exportPublicJwk,
  exportReadingJwk,
  generateReadingKeyPair,
  generateSigningKeyPair,
  pcKeyCode,
  pcSignedText,
  signCanonical,
  type PcPublicKeys,
  type Sealed,
} from '@dashlamp/core';
import type { PcPin } from '../src/lib/pc-trust';

const ME = '22222222-2222-4222-8222-222222222222';
const PC = '33333333-3333-4333-8333-333333333333';
const SESSION = '44444444-4444-4444-8444-444444444444';
const PAGE = JSON.stringify({ v: 1, first: 0, total: 1, turns: [{ who: 'agent', text: 'Done.', at: null }] });

const h = vi.hoisted(() => ({
  pins: new Map<string, unknown>(),
  calls: [] as { method: string; path: string; body: unknown }[],
  answers: {} as Record<string, unknown>,
  key: null as unknown,
  starts: [] as unknown[],
}));

vi.mock('../src/data/http', () => ({
  ApiError: class extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
  apiFetch: async (method: string, path: string, body?: unknown) => {
    h.calls.push({ method, path, body });
    return h.answers[`${method} ${path}`] ?? {};
  },
}));
vi.mock('../src/lib/device-signer', () => ({
  canSignHere: () => true,
  loadDeviceKey: async () => h.key,
  readPcPin: async (id: string) => h.pins.get(id) ?? null,
  writePcPin: async (id: string, pin: unknown) => void (pin ? h.pins.set(id, pin) : h.pins.delete(id)),
  openConversationSealed: async () => PAGE,
  signEnvelope: async (envelope: unknown) => ({ envelope, signature: 'signed' }),
  signStartHere: async (start: unknown) => {
    h.starts.push(start);
    return { start, signature: 'signed' };
  },
  uuid: () => '55555555-5555-4555-8555-555555555555',
  createDeviceKey: async () => h.key,
  ensureReadingKey: async () => true,
  forgetDeviceKey: async () => {},
  openConversationSealedBytes: async () => new Uint8Array(),
  signFileDropHere: async () => ({}),
  signStatement: async () => 'signed',
}));

const { getConversation, sendReply, sendStart, pcTrustFor, answerPcCode } = await import('../src/data/api');

let keys: PcPublicKeys;
let otherKeys: PcPublicKeys;
let signer: CryptoKey;
const sealed = { v: 1, epk: { kty: 'EC' }, iv: 'aaaa', ct: 'bbbb', keys: [] } as unknown as Sealed;
const context = conversationContext({ session_id: SESSION, pc_device_id: PC, first: 0, total: 1 });

async function makeKeys(): Promise<{ keys: PcPublicKeys; private: CryptoKey }> {
  const s = await generateSigningKeyPair();
  const r = await generateReadingKeyPair();
  return { keys: { signing_jwk: await exportPublicJwk(s.publicKey), opening_jwk: await exportReadingJwk(r.publicKey) }, private: s.privateKey };
}

/** Moves the clock past the moment a just-read queue is reused. */
let later = 0;
const realNow = Date.now.bind(Date);
vi.spyOn(Date, 'now').mockImplementation(() => realNow() + later);

function published(published_keys: PcPublicKeys | undefined, signature?: string) {
  later += 60_000;
  h.answers['GET /me/queue'] = {
    server_time: Math.floor(Date.now() / 1000),
    pcs: [{ device_id: PC, name: 'Studio PC', platform: 'win32', away: true, created_at: 1, last_seen_at: 1, revoked: false, ...(published_keys ? { keys: published_keys } : {}) }],
    phones: [{ device_id: ME, kind: 'phone', name: 'Phone', public_key_jwk: (h.key as { public_key_jwk: unknown }).public_key_jwk, fingerprint: 'x', created_at: 1, revoked: false }],
    sessions: [],
    waits: [],
    replies: [],
  };
  h.answers[`GET /me/sessions/${SESSION}/conversation`] = {
    pc_device_id: PC,
    pages: [{ first: 0, total: 1, sealed, uploaded_at: 5, ...(signature ? { signature } : {}) }],
  };
}

const replyInput = {
  wait: { wait_event_id: SESSION, session_id: SESSION, kind: 'stop' as const, answerable: true, assistant_excerpt: '', detail: {}, redactions: [], opened_at: 1 },
  pc_device_id: PC,
  session_id: SESSION,
  wait_event_id: SESSION,
  action: 'reply' as const,
  payload: { text: 'go on' },
};

beforeAll(async () => {
  const mine = await generateSigningKeyPair();
  h.key = { public_key_jwk: await exportPublicJwk(mine.publicKey), fingerprint: 'x' };
  const pc = await makeKeys();
  keys = pc.keys;
  signer = pc.private;
  otherKeys = (await makeKeys()).keys;
});
beforeEach(() => {
  h.pins.clear();
  h.calls.length = 0;
  h.starts.length = 0;
});

describe('a device that has not confirmed the computer', () => {
  it('reads, answers and starts as before, even though the computer publishes keys', async () => {
    published(keys);
    const read = await getConversation(SESSION);
    expect(read.pages).toHaveLength(1);
    expect(read.refused).toBe(0);

    h.answers['POST /me/replies'] = { reply: { reply_id: 'r', device_id: ME, pc_device_id: PC, session_id: SESSION, wait_event_id: SESSION, action: 'reply', status: 'queued', reason: null, created_at: 1, expires_at: 2, settled_at: null } };
    await sendReply(replyInput, ME);
    expect(h.calls.some((c) => c.method === 'POST' && c.path === '/me/replies')).toBe(true);

    await sendStart({ pc_device_id: PC, folder_id: SESSION, text: 'start here' });
    expect(h.starts.at(-1)).toMatchObject({ v: 1, text: 'start here' });
    expect(h.starts.at(-1)).not.toHaveProperty('sealed_text');
  });

  it('stays that way after saying the code does not match', async () => {
    published(keys);
    await answerPcCode(PC, await pcTrustFor(PC, keys), false);
    expect((await pcTrustFor(PC, keys)).state).toBe('declined');
    expect((await getConversation(SESSION)).pages).toHaveLength(1);
  });
});

describe('a device that has confirmed the computer', () => {
  const pin = async () => {
    h.pins.set(PC, { code: await pcKeyCode(keys), keys } satisfies PcPin);
  };

  it('is asked once, and Yes is remembered', async () => {
    expect((await pcTrustFor(PC, keys)).state).toBe('ask');
    await answerPcCode(PC, await pcTrustFor(PC, keys), true);
    expect((await pcTrustFor(PC, keys)).state).toBe('pinned');
  });

  it('shows what the computer signed and nothing else', async () => {
    await pin();
    published(keys);
    expect(await getConversation(SESSION)).toMatchObject({ pages: [], refused: 1 });
    published(keys, await signCanonical(pcSignedText('conversation', context, sealed), signer));
    expect(await getConversation(SESSION)).toMatchObject({ refused: 0, pages: [{ uploaded_at: 5 }] });
    // Signed for another place: not shown.
    published(keys, await signCanonical(pcSignedText('conversation', `${context}x`, sealed), signer));
    expect(await getConversation(SESSION)).toMatchObject({ pages: [], refused: 1 });
  });

  it('seals the words of a start to the computer', async () => {
    await pin();
    published(keys);
    await sendStart({ pc_device_id: PC, folder_id: SESSION, text: 'private words' });
    expect(h.starts.at(-1)).toMatchObject({ v: 2, text: '' });
    expect(JSON.stringify(h.calls.at(-1)!.body)).not.toContain('private words');
  });

  it('refuses when the computer shows other keys, and says so', async () => {
    await pin();
    published(otherKeys);
    expect((await pcTrustFor(PC, otherKeys)).state).toBe('changed');
    await expect(sendStart({ pc_device_id: PC, folder_id: SESSION, text: 'hello' })).rejects.toThrow(/code of Studio PC has changed/);
    expect(h.calls.some((c) => c.method === 'POST' && c.path === '/me/starts')).toBe(false);
  });
});
