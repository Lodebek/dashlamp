import fs from 'node:fs';
import readline from 'node:readline';
import { pcSignedText, type ConversationRequest, type ConversationUpload, type PhoneDevicePublic } from '@dashlamp/core';
import { AntigravityReader, antigravityTranscript } from './antigravity-transcript.js';
import * as C from './core.js';
import type { Logger } from './log.js';
import type { SessionRecord, TrustStore } from './stores.js';

/**
 * Reading a session's conversation for the person's own devices. The transcript file is read here,
 * on this PC, turned into plain turns, scrubbed, and sealed for the trusted devices that have a
 * reading key. Only the sealed page leaves the PC; the cloud cannot open it. Nothing in this file
 * logs conversation text, keys or tokens.
 */

const MAX_CACHED_FILES = 4;
const MAX_CACHED_STATEMENTS = 256;

interface CachedTurns {
  size: number;
  mtimeMs: number;
  turns: C.ConversationTurn[];
}

const turnCache = new Map<string, CachedTurns>();

/**
 * The turns of a transcript file, scrubbed, or null when it is missing or unreadable. The file is
 * streamed line by line (they can be tens of megabytes). A repeat call for a file whose size and
 * modified time are unchanged is answered from memory.
 */
export async function readTurns(
  file: string,
  makeReader: () => { push(line: string): void; turns(): C.ConversationTurn[] } = () => new C.ConversationReader(),
): Promise<C.ConversationTurn[] | null> {
  let st: fs.Stats;
  try {
    st = await fs.promises.stat(file);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  const hit = turnCache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    turnCache.delete(file);
    turnCache.set(file, hit);
    return hit.turns;
  }
  const reader = makeReader();
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  try {
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of lines) reader.push(line);
  } catch {
    return null;
  } finally {
    stream.destroy();
  }
  const turns = reader.turns().map((t) => ({
    ...t,
    text: C.scrub(t.text).text,
    ...(t.did ? { did: t.did.map((d) => C.scrub(d).text) } : {}),
  }));
  turnCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, turns });
  while (turnCache.size > MAX_CACHED_FILES) turnCache.delete(turnCache.keys().next().value as string);
  return turns;
}

/** Statements already checked: device id + signature + the trusted key they were checked against. */
const statementCache = new Map<string, boolean>();

/**
 * The devices a page may be sealed for. A device qualifies only if the server's list shows it with
 * a reading key and not revoked, this PC trusts it (not revoked here), and its statement verifies
 * against the signing key this PC recorded when it trusted the device. The key the server reports
 * now is never used: the server cannot make this PC seal for a key of its own.
 */
export async function pickReaders(phones: readonly PhoneDevicePublic[], trust: TrustStore): Promise<C.SealRecipient[]> {
  const out: C.SealRecipient[] = [];
  for (const p of phones) {
    if (out.length >= C.MAX_SEAL_RECIPIENTS) break;
    const rk = p.reading_key;
    if (!rk || p.revoked) continue;
    const trusted = trust.get(p.device_id);
    if (!trusted || trusted.revoked) continue;
    const cacheKey = `${p.device_id}|${rk.signature}|${trusted.jwk.x}.${trusted.jwk.y}`;
    let ok = statementCache.get(cacheKey);
    if (ok === undefined) {
      const text = C.readingKeyStatementText({ device_id: p.device_id, reading_key_jwk: rk.reading_key_jwk, issued_at: rk.issued_at });
      ok = await C.verifyCanonical(text, rk.signature, trusted.jwk);
      statementCache.set(cacheKey, ok);
      while (statementCache.size > MAX_CACHED_STATEMENTS) statementCache.delete(statementCache.keys().next().value as string);
    }
    if (ok) out.push({ device_id: p.device_id, reading_key_jwk: rk.reading_key_jwk });
  }
  return out;
}

export interface AnswerInput {
  request: ConversationRequest;
  /** This PC's session with the requested id, if it has one. */
  session: SessionRecord | undefined;
  share: boolean;
  /** The phones as the last sync answer listed them. */
  phones: readonly PhoneDevicePublic[];
  trust: TrustStore;
  pcDeviceId: string;
  upload: (page: ConversationUpload) => Promise<void>;
  /** Tells the server no page is coming, for when none can be sealed. */
  decline?: (sessionId: string, answers: number | undefined) => Promise<void>;
  /** Signs the page with this PC's key (pckeys.ts). */
  sign?: (text: string) => Promise<string>;
  log: Logger;
  /** false: say nothing when skipping (the same request was already reported). */
  logSkips?: boolean;
}

/**
 * Answers one request, always, so the device never waits for nothing: 'sent' once a sealed page
 * with the conversation was uploaded; 'declined' when there is none to give and the device was told
 * (a sealed page with no turns, which it shows as "no conversation", or, with no device to seal for,
 * a plain "not coming"); 'skipped' when it could not be told. Each refusal logs one line naming the
 * reason. A failed upload throws.
 */
export async function answerRequest(a: AnswerInput): Promise<'sent' | 'declined' | 'skipped'> {
  const logSkip = (reason: string): void => {
    if (a.logSkips !== false) a.log.info('conversation_skipped', { session_id: a.request.session_id, reason });
  };
  const readers = await pickReaders(a.phones, a.trust);
  let turns: C.ConversationTurn[] = [];
  let refused: string | null = null;
  if (!a.share) refused = 'sharing_off';
  else if (!a.session) refused = 'unknown_session';
  else if (a.session.transcript_path) {
    const read = await readTurns(a.session.transcript_path);
    if (read) turns = read;
    else refused = 'transcript_unreadable';
  } else {
    // Antigravity: its conversation file, checked again (it may have been replaced since); else what the hooks carried.
    const tool = a.session.key.slice(a.session.key.indexOf(':') + 1);
    const file = a.session.brain_transcript ? antigravityTranscript(a.session.brain_transcript, tool) : null;
    const read = file ? await readTurns(file, () => new AntigravityReader()) : null;
    if (read?.length) turns = read;
    else if (a.session.hook_turns?.length) turns = a.session.hook_turns.map((t) => ({ who: 'you' as const, text: t.text, at: t.at }));
    else refused = a.session.brain_transcript ? 'transcript_unreadable' : 'no_transcript_path';
  }
  if (readers.length === 0) {
    logSkip(refused ?? 'no_trusted_reader');
    if (!a.decline) return 'skipped';
    await a.decline(a.request.session_id, a.request.seq);
    return 'declined';
  }
  if (refused) logSkip(refused);
  const page = C.conversationPage(turns, a.request.before ?? undefined);
  const context = C.conversationContext({ session_id: a.request.session_id, pc_device_id: a.pcDeviceId, first: page.first, total: page.total });
  const sealed = await C.sealFor(readers, JSON.stringify(page), context);
  const signature = a.sign ? await a.sign(pcSignedText('conversation', context, sealed)) : undefined;
  await a.upload({ session_id: a.request.session_id, first: page.first, total: page.total, sealed, ...(signature ? { signature } : {}), ...(a.request.seq !== undefined ? { answers: a.request.seq } : {}) });
  if (refused) return 'declined';
  a.log.info('conversation_sent', { session_id: a.request.session_id, readers: readers.length, turns: page.turns.length });
  return 'sent';
}

/** Reads one request out of the server's answer, or null when it is not the documented shape. */
export function readRequest(v: unknown): ConversationRequest | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!C.isUuid(o.session_id) || typeof o.requested_at !== 'number' || !Number.isFinite(o.requested_at)) return null;
  const before = o.before;
  if (before !== null && before !== undefined && !(typeof before === 'number' && Number.isInteger(before) && before >= 0)) return null;
  const seq = typeof o.seq === 'number' && Number.isSafeInteger(o.seq) && o.seq >= 0 ? { seq: o.seq } : {};
  return { session_id: o.session_id, before: before ?? null, requested_at: o.requested_at, ...seq };
}
