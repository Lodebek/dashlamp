import { beforeAll, describe, expect, it } from 'vitest';
import {
  DROP_LIFETIME_SECONDS,
  DROP_MAX_FILE_BYTES,
  DROP_PURPOSE,
  dropChunkContext,
  dropLimitProblem,
  dropMessageContext,
  dropPartBytes,
  exportReadingJwk,
  exportPublicJwk,
  FILE_CHUNK_BYTES,
  filesAddedText,
  generateReadingKeyPair,
  okDropName,
  openSealed,
  openSealedBytes,
  parsePcKeys,
  pcKeyCode,
  pcSignedText,
  sealBytesFor,
  sealFor,
  signCanonical,
  signEnvelope,
  signFileDrop,
  signStart,
  START_PURPOSE,
  startTextContext,
  uuid,
  verifyCanonical,
  verifyFileDrop,
  verifyReply,
  verifyStart,
  type FileDrop,
  type PcPublicKeys,
  type StartEnvelope,
  type VerifyContext,
  type VerifyDropContext,
  type VerifyStartContext,
} from '../src/index.js';
import { makeEnvelope, makePhone, NOW, type Phone } from './helpers.js';

const PC = uuid();
const SESSION = uuid();
let phone: Phone;
let stranger: Phone;

beforeAll(async () => {
  phone = await makePhone();
  stranger = await makePhone();
});

const file = (name = 'notes.txt', size = 5) => ({ name, size, sha256: 'ab'.repeat(32) });
const drop = (o: Partial<FileDrop> = {}): FileDrop => ({
  purpose: DROP_PURPOSE,
  v: 1,
  request_id: uuid(),
  device_id: phone.deviceId,
  pc_device_id: PC,
  session_id: SESSION,
  note: 'Use these.',
  issued_at: NOW,
  expires_at: NOW + DROP_LIFETIME_SECONDS,
  files: [file()],
  ...o,
});
const signed = async (o: Partial<FileDrop> = {}, by = phone) => signFileDrop(drop(o), by.keys.privateKey);
const ctx = (o: Partial<VerifyDropContext> = {}): VerifyDropContext => ({
  pcDeviceId: PC,
  now: NOW + 5,
  trustedDevices: (id) => (id === phone.deviceId ? { jwk: phone.jwk, revoked: false } : undefined),
  hasSeenRequestId: () => false,
  session: (id) => (id === SESSION ? 'open' : undefined),
  ...o,
});
const why = async (s: unknown, c: VerifyDropContext = ctx()) => {
  const r = await verifyFileDrop(s, c);
  return r.ok ? 'ok' : r.reason;
};

describe('a signed message adding files', () => {
  it('passes when everything is right', async () => {
    expect(await why(await signed())).toBe('ok');
  });

  it('is refused for every way it can be wrong', async () => {
    const good = await signed();
    expect(await why({ ...good, drop: { ...good.drop, note: 'Other words.' } })).toBe('bad_signature');
    expect(await why({ ...good, drop: { ...good.drop, files: [file('other.txt')] } })).toBe('bad_signature');
    expect(await why({ ...good, extra: 1 })).toBe('malformed');
    expect(await why(await signed({ device_id: stranger.deviceId }, stranger))).toBe('unknown_device');
    expect(await why(await signed({}, stranger))).toBe('bad_signature');
    expect(await why(good, ctx({ trustedDevices: () => ({ jwk: phone.jwk, revoked: true }) }))).toBe('revoked_device');
    expect(await why(await signed({ pc_device_id: uuid() }))).toBe('wrong_pc');
    expect(await why(await signed({ expires_at: NOW + DROP_LIFETIME_SECONDS + 1 }))).toBe('lifetime_too_long');
    expect(await why(await signed({ issued_at: NOW + 500, expires_at: NOW + 600 }))).toBe('not_yet_valid');
    expect(await why(good, ctx({ now: NOW + DROP_LIFETIME_SECONDS + 31 }))).toBe('expired');
    expect(await why(good, ctx({ hasSeenRequestId: () => true }))).toBe('replayed');
    expect(await why(await signed({ session_id: uuid() }))).toBe('unknown_session');
    expect(await why(good, ctx({ session: () => 'closed' }))).toBe('session_closed');
  });

  it('checks each limit', async () => {
    expect(await why(await signed({ files: Array.from({ length: 20 }, (_, i) => file(`f${i}.txt`)) }))).toBe('ok');
    expect(await why(await signed({ files: Array.from({ length: 21 }, (_, i) => file(`f${i}.txt`)) }))).toBe('too_many_files');
    expect(await why(await signed({ files: [file('a.bin', DROP_MAX_FILE_BYTES)] }))).toBe('ok');
    expect(await why(await signed({ files: [file('a.bin', DROP_MAX_FILE_BYTES + 1)] }))).toBe('file_too_large');
    expect(await why(await signed({ files: [1, 2, 3].map((i) => file(`${i}.bin`, 9 * 1024 * 1024)) }))).toBe('too_much');
    expect(dropLimitProblem([])).toBeNull();
  });

  it('never verifies as a reply or a start, and neither of those verifies as it', async () => {
    const d = await signed();
    const replyCtx: VerifyContext = {
      pcDeviceId: PC,
      now: NOW + 5,
      trustedDevices: () => ({ jwk: phone.jwk, revoked: false }),
      hasSeenReplyId: () => false,
      findOpenWait: () => undefined,
    };
    const startCtx: VerifyStartContext = {
      pcDeviceId: PC,
      now: NOW + 5,
      trustedDevices: () => ({ jwk: phone.jwk, revoked: false }),
      hasSeenRequestId: () => false,
      hasFolder: () => true,
    };
    expect((await verifyReply(d, replyCtx)).ok).toBe(false);
    expect((await verifyReply({ envelope: d.drop, signature: d.signature }, replyCtx)).ok).toBe(false);
    expect((await verifyStart(d, startCtx)).ok).toBe(false);
    expect((await verifyStart({ start: d.drop, signature: d.signature }, startCtx)).ok).toBe(false);
    const reply = await signEnvelope(makeEnvelope({ device_id: phone.deviceId, pc_device_id: PC, session_id: SESSION, wait_event_id: uuid() }), phone.keys.privateKey);
    expect(await why(reply)).toBe('malformed');
    expect(await why({ drop: reply.envelope, signature: reply.signature })).toBe('malformed');
    const start = await signStart(
      { purpose: START_PURPOSE, v: 1, request_id: uuid(), device_id: phone.deviceId, pc_device_id: PC, folder_id: uuid(), text: 'go', issued_at: NOW, expires_at: NOW + 60 },
      phone.keys.privateKey,
    );
    expect(await why(start)).toBe('malformed');
    expect(await why({ drop: start.start, signature: start.signature })).toBe('malformed');
  });
});

describe('file names', () => {
  it.each(['report.pdf', 'Sales figures (May) 2.xlsx', 'résumé.docx', 'console.log', 'claude-notes.md', 'con-tract.txt'])('allows %s', (n) => {
    expect(okDropName(n)).toBe(true);
  });

  it.each([
    '', '.', '..', '../up.txt', 'a/b.txt', 'a\\b.txt', 'C:evil.txt', 'file.txt:stream', 'a..b', 'CLAUDE.md', 'claude.md', 'Claude.local.md', 'AGENTS.md', '.mcp.json',
    '.env', '.gitignore', '.claude', '.git', 'CON', 'con.txt', 'PRN', 'aux.c', 'NUL .txt', 'COM1.log', 'lpt9', 'trailing.', 'trailing ', 'bad\u0000.txt',
    'line\nbreak.txt', 'gnp.\u202etxt.exe', 'what?.txt', 'star*.txt', 'pipe|.txt', 'quote".txt', 'x'.repeat(181),
  ])('refuses %j', (n) => {
    expect(okDropName(n)).toBe(false);
  });

  it('a refused name refuses the whole send and says which file', async () => {
    const r = await verifyFileDrop(await signed({ files: [file('ok.txt'), file('CLAUDE.md')] }), ctx());
    expect(r).toEqual({ ok: false, reason: 'bad_name', file: 1 });
  });
});

describe('sealing', () => {
  async function pcKeys() {
    const signing = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const opening = await generateReadingKeyPair();
    const keys: PcPublicKeys = { signing_jwk: await exportPublicJwk(signing.publicKey), opening_jwk: await exportReadingJwk(opening.publicKey) };
    return { keys, signing, opening };
  }

  it('a chunk opens only in its own place', async () => {
    const pc = await pcKeys();
    const to = [{ device_id: PC, reading_key_jwk: pc.keys.opening_jwk }];
    const bytes = new Uint8Array(FILE_CHUNK_BYTES + 3).map((_, i) => i % 251);
    const at = { pc_device_id: PC, session_id: SESSION, request_id: uuid(), file: 0, part: 0, parts: 2, size: bytes.length };
    const sealed = await sealBytesFor(to, dropPartBytes(bytes, 0), dropChunkContext(at));
    expect(await openSealedBytes(sealed, PC, pc.opening.privateKey, dropChunkContext(at))).toEqual(dropPartBytes(bytes, 0));
    expect(dropPartBytes(bytes, 1)).toHaveLength(3);
    for (const moved of [{ file: 1 }, { part: 1 }, { parts: 3 }, { size: 1 }, { request_id: uuid() }, { session_id: uuid() }]) {
      await expect(openSealedBytes(sealed, PC, pc.opening.privateKey, dropChunkContext({ ...at, ...moved }))).rejects.toThrow();
    }
    const tampered = { ...sealed, ct: (sealed.ct[0] === 'A' ? 'B' : 'A') + sealed.ct.slice(1) };
    await expect(openSealedBytes(tampered, PC, pc.opening.privateKey, dropChunkContext(at))).rejects.toThrow();
    expect(dropMessageContext(at)).not.toBe(dropChunkContext(at));
  });

  it("a PC's code changes with either key, and its signature covers the page and its place", async () => {
    const a = await pcKeys();
    const b = await pcKeys();
    const code = await pcKeyCode(a.keys);
    expect(code).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){4}$/);
    expect(await pcKeyCode({ ...a.keys, opening_jwk: b.keys.opening_jwk })).not.toBe(code);
    expect(await pcKeyCode({ ...a.keys, signing_jwk: b.keys.signing_jwk })).not.toBe(code);
    expect(parsePcKeys({ ...a.keys, extra: 1 })).toBeNull();
    expect(parsePcKeys(a.keys)).toEqual(a.keys);
    const sealed = await sealFor([{ device_id: phone.deviceId, reading_key_jwk: b.keys.opening_jwk }], 'words', 'ctx');
    const signature = await signCanonical(pcSignedText('conversation', 'ctx', sealed), a.signing.privateKey);
    const ok = (kind: 'conversation' | 'made-list', context: string) => verifyCanonical(pcSignedText(kind, context, sealed), signature, a.keys.signing_jwk);
    expect(await ok('conversation', 'ctx')).toBe(true);
    expect(await ok('conversation', 'other place')).toBe(false);
    expect(await ok('made-list', 'ctx')).toBe(false);
    expect(await verifyCanonical(pcSignedText('conversation', 'ctx', sealed), signature, b.keys.signing_jwk)).toBe(false);
  });

  it('a start with sealed words is signed over the sealed words and opened only by the PC', async () => {
    const pc = await pcKeys();
    const base: StartEnvelope = { purpose: START_PURPOSE, v: 2, request_id: uuid(), device_id: phone.deviceId, pc_device_id: PC, folder_id: uuid(), text: '', issued_at: NOW, expires_at: NOW + 60 };
    const sealed_text = await sealFor([{ device_id: PC, reading_key_jwk: pc.keys.opening_jwk }], 'Plan the party.', startTextContext(base));
    const s = await signStart({ ...base, sealed_text }, phone.keys.privateKey);
    expect(JSON.stringify(s)).not.toContain('party');
    const c: VerifyStartContext = {
      pcDeviceId: PC,
      now: NOW + 5,
      trustedDevices: () => ({ jwk: phone.jwk, revoked: false }),
      hasSeenRequestId: () => false,
      hasFolder: () => true,
      openText: (x, context) => openSealed(x, PC, pc.opening.privateKey, context),
    };
    expect(await verifyStart(s, c)).toMatchObject({ ok: true, start: { text: 'Plan the party.' } });
    const other = await pcKeys();
    expect(await verifyStart(s, { ...c, openText: (x, context) => openSealed(x, PC, other.opening.privateKey, context) })).toEqual({ ok: false, reason: 'sealed_for_other_keys' });
    const moved = await signStart({ ...base, sealed_text, folder_id: uuid() }, phone.keys.privateKey);
    expect(await verifyStart(moved, c)).toEqual({ ok: false, reason: 'sealed_for_other_keys' });
    await expect(signStart({ ...base, sealed_text, text: 'also plain' }, phone.keys.privateKey)).rejects.toThrow();
  });

  it('says where each added file is, then the note', () => {
    expect(filesAddedText([{ path: 'dashlamp-inbox/x/a.txt', size: 2048 }], 'Read it.')).toBe('Files added to your working folder:\n- dashlamp-inbox/x/a.txt (2 KB)\n\nRead it.');
    expect(filesAddedText([{ path: 'p', size: 3 }], '  ')).toBe('Files added to your working folder:\n- p (3 bytes)');
  });
});
