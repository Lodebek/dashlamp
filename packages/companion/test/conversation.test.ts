/**
 * Reading a session's conversation for the person's own devices: the transcript becomes plain
 * turns with secrets removed, the page is sealed only for devices this PC trusts (checked against
 * the signing key it recorded, never the one the server reports now), and the cloud only ever
 * receives the sealed page.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  conversationContext,
  generateSigningKeyPair,
  exportPublicJwk,
  isConversationPage,
  openSealed,
  validateSealedShape,
  type ConversationPage,
  type PhoneDevicePublic,
} from '@dashlamp/core';
import { pickReaders, readTurns } from '../src/conversation.js';
import { TrustStore } from '../src/stores.js';
import { ANTIGRAVITY_HOOK, CLAUDE_HOOK, cleanupTemps, runHook, sleep, startHarness, tempDir, waitFor, type Harness } from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';
import { FakePhone } from './helpers/phone.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

// A key that core's scrubber redacts (OpenAI key shape), built so this file holds no real-looking secret.
const SECRET = `sk-${'a1B2c3D4'.repeat(5)}`;

function line(o: unknown): string {
  return JSON.stringify(o);
}

function writeTranscript(file: string, extra: string[] = []): void {
  const lines = [
    line({ type: 'summary', summary: 'internal' }),
    line({ type: 'user', timestamp: '2026-12-19T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>hidden note</system-reminder>\nPlease build the app' }] } }),
    line({
      type: 'assistant',
      timestamp: '2026-12-19T10:00:05Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: `Building now. The key is ${SECRET} for the record.` },
          { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm run build --secret-flag', description: 'build the app' } },
        ],
      },
    }),
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'TOOL OUTPUT SHOULD NOT SHOW' }] } }),
    ...extra,
  ];
  fs.writeFileSync(file, lines.join('\n') + '\n');
}

describe('readTurns', () => {
  it('keeps typed text, drops wrapped blocks and tool output, shows a tool call as a line, and redacts secrets', async () => {
    const file = path.join(tempDir(), 't.jsonl');
    writeTranscript(file);
    const turns = (await readTurns(file))!;
    expect(turns.map((t) => t.who)).toEqual(['you', 'agent']);
    expect(turns[0]!.text).toBe('Please build the app');
    expect(turns[1]!.did).toEqual(['Ran a command: build the app']);
    const all = JSON.stringify(turns);
    expect(all).not.toContain('hidden note');
    expect(all).not.toContain('TOOL OUTPUT');
    expect(all).not.toContain('--secret-flag');
    expect(all).not.toContain(SECRET);
    expect(turns[1]!.text).toContain('Building now.');
  });

  it('answers a repeat from memory until the file changes', async () => {
    const file = path.join(tempDir(), 't.jsonl');
    writeTranscript(file);
    const first = await readTurns(file);
    expect(await readTurns(file)).toBe(first);
    writeTranscript(file, [line({ type: 'user', message: { role: 'user', content: 'One more thing' } })]);
    const next = (await readTurns(file))!;
    expect(next).not.toBe(first);
    expect(next[next.length - 1]!.text).toBe('One more thing');
  });

  it('returns null for a missing file', async () => {
    expect(await readTurns(path.join(tempDir(), 'nope.jsonl'))).toBeNull();
  });
});

describe('pickReaders', () => {
  async function setup(): Promise<{ trust: TrustStore; phone: FakePhone; listed: () => PhoneDevicePublic }> {
    const phone = await new FakePhone('Pixel 9').init();
    await phone.makeReadingKey();
    const trust = new TrustStore(tempDir());
    trust.trust({ device_id: phone.deviceId, name: phone.name, jwk: phone.jwk, fingerprint: phone.fingerprint, trusted_at: 1 });
    return { trust, phone, listed: () => phone.listing() };
  }
  const ids = (r: { device_id: string }[]): string[] => r.map((x) => x.device_id);

  it('takes a trusted device with a valid statement', async () => {
    const { trust, phone, listed } = await setup();
    expect(ids(await pickReaders([listed()], trust))).toEqual([phone.deviceId]);
  });

  it('skips a device the PC has not trusted', async () => {
    const { phone, listed } = await setup();
    expect(await pickReaders([listed()], new TrustStore(tempDir()))).toEqual([]);
    expect(phone.deviceId).toBeTruthy();
  });

  it('skips a device revoked on this PC, and one revoked in the sync answer', async () => {
    const { trust, phone, listed } = await setup();
    expect(await pickReaders([listed()], trust).then(ids)).toEqual([phone.deviceId]);
    expect(await pickReaders([{ ...listed(), revoked: true }], trust)).toEqual([]);
    trust.applyServerList([], 5);
    expect(await pickReaders([listed()], trust)).toEqual([]);
  });

  it('skips a device that sent no reading key', async () => {
    const { trust, listed } = await setup();
    const { reading_key: _drop, ...bare } = listed();
    expect(await pickReaders([bare], trust)).toEqual([]);
  });

  it('skips a statement signed by a different key', async () => {
    const { trust, phone } = await setup();
    const other = await generateSigningKeyPair();
    await phone.makeReadingKey(other.privateKey);
    expect(await pickReaders([phone.listing()], trust)).toEqual([]);
  });

  it('skips a statement whose device id was swapped', async () => {
    const { trust, phone } = await setup();
    await phone.makeReadingKey(phone.signingKey, 'a-different-device-id');
    expect(await pickReaders([phone.listing()], trust)).toEqual([]);
  });

  it('checks against the key it trusted, not the key the server reports now', async () => {
    const { trust, phone } = await setup();
    // The server swaps in a signing key of an attacker and a reading key vouched for by that key.
    const attacker = await generateSigningKeyPair();
    const attackerJwk = await exportPublicJwk(attacker.publicKey);
    await phone.makeReadingKey(attacker.privateKey);
    const listing = { ...phone.listing(), public_key_jwk: attackerJwk };
    expect(await pickReaders([listing], trust)).toEqual([]);
  });

  it('seals for at most 16 devices', async () => {
    const trust = new TrustStore(tempDir());
    const listed: PhoneDevicePublic[] = [];
    for (let i = 0; i < 18; i++) {
      const p = await new FakePhone(`P${i}`).init();
      await p.makeReadingKey();
      trust.trust({ device_id: p.deviceId, name: p.name, jwk: p.jwk, fingerprint: p.fingerprint, trusted_at: 1 });
      listed.push(p.listing());
    }
    expect(await pickReaders(listed, trust)).toHaveLength(16);
  });
});

describe('a conversation request, end to end', () => {
  const P = claudePayloads('44444444-4444-4444-8444-444444444444', 'C:\\work\\delta');

  async function start(config: { share_conversation?: boolean } = {}, trustPhone = true): Promise<{ hh: Harness; sessionId: string }> {
    const hh = await startHarness({ config, trustPhone });
    h = hh;
    await hh.phone.makeReadingKey();
    hh.cloud.phones = [hh.phone.listing()];
    const file = path.join(hh.home, 'transcript.jsonl');
    writeTranscript(file);
    await runHook(CLAUDE_HOOK, ['SessionStart'], { ...P.sessionStart, transcript_path: file }, hh.pipe);
    const st = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>;
    const sessionId = (st.sessions as { session_id: string }[])[0]!.session_id;
    return { hh, sessionId };
  }
  const requestAndSync = async (hh: Harness, sessionId: string, before: number | null = null): Promise<void> => {
    hh.cloud.conversationRequests = [{ session_id: sessionId, before, requested_at: Math.floor(Date.now() / 1000) }];
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
  };

  it('uploads one sealed page that only the device can open, and not again for the same request', async () => {
    const { hh, sessionId } = await start();
    await requestAndSync(hh, sessionId);
    await waitFor(() => hh.cloud.conversationUploads.length === 1, 8000, 'the sealed page to arrive');
    const up = hh.cloud.conversationUploads[0] as { page: { session_id: string; first: number; total: number; sealed: unknown } };
    expect(up.page.session_id).toBe(sessionId);
    expect(validateSealedShape(up.page.sealed)).toBe(true);
    const text = JSON.stringify(hh.cloud.conversationUploads[0]) + hh.cloud.conversationUploadRaw[0]!;
    expect(text).not.toContain('Please build the app');
    expect(text).not.toContain('Building now');
    const plain = await openSealed(
      up.page.sealed,
      hh.phone.deviceId,
      hh.phone.reading!.privateKey,
      conversationContext({ session_id: sessionId, pc_device_id: hh.cloud.pcDeviceId, first: up.page.first, total: up.page.total }),
    );
    const page = JSON.parse(plain) as ConversationPage;
    expect(isConversationPage(page)).toBe(true);
    expect(page.turns[0]!.text).toBe('Please build the app');
    expect(page.turns[1]!.text).toContain('Building now.');
    expect(plain).not.toContain(SECRET);

    // The same request listed again is not answered again.
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    await sleep(200);
    expect(hh.cloud.conversationUploads).toHaveLength(1);
  });

  it('says which request a page answers, and answers a second one made in the same second', async () => {
    const { hh, sessionId } = await start();
    const now = Math.floor(Date.now() / 1000);
    for (const seq of [41, 42]) {
      hh.cloud.conversationRequests = [{ session_id: sessionId, before: null, requested_at: now, seq }];
      await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
      await waitFor(() => hh.cloud.conversationUploads.length === seq - 40, 8000, 'the sealed page to arrive');
    }
    expect((hh.cloud.conversationUploads as { page: { answers?: number } }[]).map((u) => u.page.answers)).toEqual([41, 42]);
  });

  /** Opens an uploaded page as the phone would. */
  async function opened(hh: Harness, sessionId: string, at = 0): Promise<ConversationPage> {
    const up = hh.cloud.conversationUploads[at] as { page: { first: number; total: number; sealed: unknown } };
    const context = conversationContext({ session_id: sessionId, pc_device_id: hh.cloud.pcDeviceId, first: up.page.first, total: up.page.total });
    return JSON.parse(await openSealed(up.page.sealed as never, hh.phone.deviceId, hh.phone.reading!.privateKey, context)) as ConversationPage;
  }

  it('sharing conversations turned off: answers at once with a sealed page that holds nothing', async () => {
    const { hh, sessionId } = await start({ share_conversation: false });
    await requestAndSync(hh, sessionId);
    await waitFor(() => hh.cloud.conversationUploads.length === 1, 8000, 'the answer');
    expect((await opened(hh, sessionId)).turns).toEqual([]);
    const st = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>;
    expect(st.conversations_shared).toBe(false);
  });

  it('a transcript that cannot be read: answers at once with a sealed page that holds nothing, once', async () => {
    const { hh, sessionId } = await start();
    fs.rmSync(path.join(hh.home, 'transcript.jsonl'));
    await requestAndSync(hh, sessionId);
    await waitFor(() => hh.cloud.conversationUploads.length === 1, 8000, 'the answer');
    expect((await opened(hh, sessionId)).total).toBe(0);
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    await sleep(200);
    expect(hh.cloud.conversationUploads).toHaveLength(1);
  });

  it('no trusted device can read: tells the server no page is coming, and sends no page', async () => {
    const { hh, sessionId } = await start({}, false);
    await requestAndSync(hh, sessionId);
    await waitFor(() => hh.cloud.conversationUploads.length === 1, 8000, 'the notice');
    expect(hh.cloud.conversationUploads[0]).toEqual({ unavailable: { session_id: sessionId } });
  });

  it('Antigravity: two stops make two turns, sealed; a continuation of the same words adds none', async () => {
    const hh = await startHarness({});
    h = hh;
    await hh.phone.makeReadingKey();
    hh.cloud.phones = [hh.phone.listing()];
    const stop = (lastUserInput: string | undefined, over: Record<string, unknown> = {}) =>
      runHook(ANTIGRAVITY_HOOK, ['Stop'], { conversationId: 'ag-turns', cwd: 'C:\\work\\ag', fullyIdle: false, lastUserInput, ...over }, hh.pipe);
    await stop('Add a dark theme');
    await stop('Now do the settings page');
    await stop('Now do the settings page', { continuationActive: true });
    const st = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>;
    const sessionId = (st.sessions as { session_id: string }[])[0]!.session_id;
    await requestAndSync(hh, sessionId);
    await waitFor(() => hh.cloud.conversationUploads.length === 1, 8000, 'the sealed page');
    const page = await opened(hh, sessionId);
    expect(isConversationPage(page)).toBe(true);
    expect(page.turns.map((t) => [t.who, t.text])).toEqual([
      ['you', 'Add a dark theme'],
      ['you', 'Now do the settings page'],
    ]);
    expect(hh.cloud.conversationUploadRaw[0]).not.toContain('dark theme');
  });

  it('a session with nothing to read (no transcript, no words from the hooks): answers with no turns', async () => {
    const hh = await startHarness({});
    h = hh;
    await hh.phone.makeReadingKey();
    hh.cloud.phones = [hh.phone.listing()];
    await runHook(ANTIGRAVITY_HOOK, ['Stop'], { conversationId: 'ag-none', cwd: 'C:\\work\\ag', fullyIdle: false }, hh.pipe);
    const st = (await hh.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as Record<string, unknown>;
    const sessionId = (st.sessions as { session_id: string }[])[0]!.session_id;
    await requestAndSync(hh, sessionId);
    await waitFor(() => hh.cloud.conversationUploads.length === 1, 8000, 'the answer');
    expect((await opened(hh, sessionId)).turns).toEqual([]);
  });
});
