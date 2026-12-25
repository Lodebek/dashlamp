/**
 * Browser-side data access. Every screen gets data ONLY through the functions in this file.
 *
 * Each one calls the signed-in API (docs/ARCHITECTURE.md, "API"; exact bodies in
 * packages/server/src/routes) through apiFetch, and maps the server's shapes (./wire) to what the
 * screens render (./types). Anything the server does not send is derived here from what it does
 * send, and never made up. Failures arrive as ApiError with the server's message for a person.
 *
 * The private signing key never leaves src/lib/device-signer.ts; this file only asks it to sign.
 */
import type { PhoneDevicePublic, ReplyEnvelope, StandingRule, UnixSeconds, Uuid, WaitSnapshot } from '@/lib/core';
import { parsePcKeys, sealFor, startTextContext, folderListContext, isFolderList, END_LIFETIME_SECONDS, END_PURPOSE, SHOW_CODE_LIFETIME_SECONDS, SHOW_CODE_PURPOSE, START_LIFETIME_SECONDS, START_PURPOSE, conversationContext, isConversationPage, isMadeList, madeListContext, notifyRegistrationText, sha256Hex, waitDigest, MAX_REPLY_LIFETIME_SECONDS } from '@/lib/core';
import { BRAND } from '@/lib/brand';
import {
  canSignHere,
  createDeviceKey,
  ensureReadingKey,
  forgetDeviceKey,
  loadDeviceKey,
  openConversationSealed,
  openConversationSealedBytes,
  readPcPin,
  signEnvelope,
  signFileDropHere,
  writePcPin,
  signEndHere,
  signShowCodeHere,
  signStartHere,
  signStatement,
  uuid,
  type DeviceKeyInfo,
} from '@/lib/device-signer';
import type { OpenedPage, PageAsk } from '@/lib/conversation-merge';
import type { DropDeps } from '@/lib/drop-flow';
import { changedKeysWords, fromThatPc, pcTrust, type PcTrust } from '@/lib/pc-trust';
import type { FileFetchDeps, FileStatus } from '@/lib/file-fetch';
import {
  askPermission,
  devicePlatform,
  existingSubscription,
  forgetWanted,
  permission,
  pushEnvironment,
  rememberWanted,
  serverKeyOf,
  subscribe,
  subscriptionKeys,
  unsubscribe,
  wantedDevice,
} from '@/lib/push-client';
import { nowSeconds } from '@/lib/time';
import { ApiError, apiFetch } from './http';
import { carryLockTo, checkHeader, deviceProof, riskyProof } from './lock';
import type {
  BrowserOrigin,
  ConversationView,
  DecisionView,
  DevicesView,
  NotificationsView,
  NotifyPrefs,
  NotifyPrefsView,
  PairLookup,
  PcConnection,
  PcView,
  PhoneView,
  Platform,
  QueueItem,
  QueueView,
  ReplyStatusView,
  RuleInput,
  RulesView,
  SendReplyInput,
  SessionDetailView,
  SessionView,
  SetupStep,
  SetupSummary,
  SignerKind,
  StartView,
  ThisDevice,
} from './types';
import type {
  DecisionsResponse,
  FoldersResponse,
  AskResponse, StartResponse,
  ConversationListResponse,
  DropResponse,
  DeviceRegisterResponse,
  DeviceRenameResponse,
  MarkAllResponse,
  MarkResponse,
  NotificationsResponse,
  NotificationSubscribeResponse,
  NotifyPrefsResponse,
  PairApprovedResponse,
  PairLookupResponse,
  PcInfo,
  QueueResponse,
  QueueSession,
  QueueWait,
  ReplyInfo,
  ReplyResponse,
  RuleInfo,
  RuleResponse,
  RulesResponse,
} from './wire';

import { changeSeq, noteMark } from '@/lib/change-signal';
import { setupFrom } from '@/lib/setup-steps';
export { ApiError } from './http';

/** Replies are valid for 10 minutes: inside the PC's 15-minute maximum, with room for skew. */
export const REPLY_LIFETIME_S = Math.min(600, MAX_REPLY_LIFETIME_SECONDS);

/**
 * A PC that has not synced for this long counts as not reachable. Same as the server's default
 * `unresponsiveAfterSeconds`, which marks that PC's WORKING sessions UNRESPONSIVE at the same time.
 * (An away PC syncs at least every 2 minutes; a PC at the desk does not sync at all.)
 */
export const PC_QUIET_AFTER_S = 600;

/** A wait that another device answered this recently is explained on the session page. */
const ANSWERED_ELSEWHERE_WINDOW_S = 600;

const id = (s: string) => encodeURIComponent(s);

// ---------------------------------------------------------------------------
// Shared reads
// ---------------------------------------------------------------------------

/**
 * Several parts of a page read the queue at nearly the same moment (tab badges, the page itself,
 * an open session). They share one request, and a result this fresh is reused.
 */
const QUEUE_REUSE_MS = 1000;
/** The shared request, and the change count (src/lib/change-signal.ts) it was started under. */
let queueInFlight: { p: Promise<QueueResponse>; seq: number } | null = null;
let queueLast: { at: number; seq: number; data: QueueResponse } | null = null;
/** When each answer was asked for: a read may be handed an answer to an earlier request. */
const requestedAt = new WeakMap<QueueResponse, number>();
/** Counts requests as they start, so an older one answering late never counts as the latest. */
let queueAsked = 0;

function fetchQueue(): Promise<QueueResponse> {
  // Sharing stops at a change. A request that started before the change was announced may carry
  // the queue from before it; handing that to a read made because of the change would leave the
  // page on old data, and for as long as that request took (December 20: a session's second
  // question did not appear for a minute). So a read after a change always asks again.
  const seq = changeSeq();
  if (queueInFlight && queueInFlight.seq === seq) return queueInFlight.p;
  if (queueLast && queueLast.seq === seq && Date.now() - queueLast.at < QUEUE_REUSE_MS) return Promise.resolve(queueLast.data);
  const asked = ++queueAsked;
  const started = Date.now();
  const p: Promise<QueueResponse> = apiFetch<QueueResponse>('GET', '/me/queue')
    .then((data) => {
      // An older request answering after a newer one (or after the person changed something)
      // must not become "the latest".
      if (asked === queueAsked) queueLast = { at: Date.now(), seq, data };
      noteMark(data.mark, data.mark_key);
      requestedAt.set(data, started);
      return data;
    })
    .finally(() => {
      if (queueInFlight?.p === p) queueInFlight = null;
    });
  queueInFlight = { p, seq };
  return p;
}

/** After any change, the next read asks the server again. */
function invalidateQueue() {
  queueInFlight = null;
  queueLast = null;
  queueAsked++; // a request already on its way predates the change
}

/**
 * The tab badge needs the number of proposed decisions, which the queue response does not carry.
 * It is read from the decisions route at most this often (and again after any decision action).
 */
const PROPOSED_REUSE_MS = 30_000;
let proposedLast: { at: number; count: number } | null = null;
let proposedInFlight: Promise<number> | null = null;

function proposedCount(): Promise<number> {
  if (proposedInFlight) return proposedInFlight;
  if (proposedLast && Date.now() - proposedLast.at < PROPOSED_REUSE_MS) return Promise.resolve(proposedLast.count);
  const p: Promise<number> = apiFetch<DecisionsResponse>('GET', '/me/decisions?status=PROPOSED&limit=200')
    .then((r) => {
      proposedLast = { at: Date.now(), count: r.decisions.length };
      return proposedLast.count;
    })
    .finally(() => {
      if (proposedInFlight === p) proposedInFlight = null;
    });
  proposedInFlight = p;
  return p;
}

/** This browser's key, if it has one (never throws: a browser without key storage has none). */
async function localKey(): Promise<DeviceKeyInfo | null> {
  if (!canSignHere()) return null;
  try {
    return await loadDeviceKey();
  } catch {
    return null;
  }
}

/** The registered phone that holds exactly this key: the live one if any, else the newest. */
function phoneForKey(phones: PhoneDevicePublic[], key: DeviceKeyInfo | null): PhoneDevicePublic | null {
  if (!key) return null;
  const same = phones.filter((p) => p.public_key_jwk.x === key.public_key_jwk.x && p.public_key_jwk.y === key.public_key_jwk.y);
  return same.find((p) => !p.revoked) ?? same[same.length - 1] ?? null;
}

/** The phone this browser is registered as, as last seen; used to forget the key on self-revoke. */
let thisDeviceId: Uuid | null = null;

// ---------------------------------------------------------------------------
// Mapping server shapes to view shapes
// ---------------------------------------------------------------------------

function platformOf(raw: string): Platform {
  const p = raw.trim().toLowerCase();
  if (p.startsWith('win')) return 'windows';
  if (p === 'darwin' || p.startsWith('mac') || p === 'osx') return 'macos';
  if (p.startsWith('linux')) return 'linux';
  return 'other';
}

function toPcView(pc: PcInfo, now: UnixSeconds): PcView {
  // The server's own verdict when it sends one; the old rule for a server that does not.
  const connection: PcConnection =
    pc.reach ?? (pc.last_seen_at === null ? 'never_synced' : now - pc.last_seen_at <= PC_QUIET_AFTER_S ? 'online' : 'unreachable');
  return {
    device_id: pc.device_id,
    name: pc.name,
    platform: platformOf(pc.platform),
    paired_at: pc.created_at,
    last_sync_at: pc.last_seen_at,
    connection,
    away: pc.away,
    revoked: pc.revoked,
    ...(parsePcKeys(pc.keys) ? { keys: parsePcKeys(pc.keys)! } : {}),
  };
}

function toSessionView(s: QueueSession): SessionView {
  return {
    session_id: s.session_id,
    adapter: s.adapter,
    project_slug: s.project_slug,
    title: s.title,
    status: s.status,
    ...(s.current_task !== null ? { current_task: s.current_task } : {}),
    updated_at: s.updated_at,
    reports_unread: s.reports_unread === true,
    finished_at: s.finished_at ?? null,
    unread_since: s.unread_since ?? null,
    failed: s.failed === true,
    ran_seconds: s.ran_seconds ?? null,
    ready: s.ready === true,
    ...(s.can_end === true ? { can_end: true } : {}),
    ...(s.no_reply ? { no_reply: s.no_reply } : {}),
  };
}

function toWait(w: QueueWait): WaitSnapshot {
  return {
    wait_event_id: w.wait_event_id,
    session_id: w.session_id,
    kind: w.kind,
    answerable: w.answerable,
    assistant_excerpt: w.assistant_excerpt,
    detail: w.detail,
    redactions: w.redactions,
    incomplete: w.incomplete === true,
    opened_at: w.opened_at,
  };
}

type BrowserRow = NonNullable<QueueResponse['browser_sessions']>[number];

/** A chat tab's "where": the browser and the name its owner gave that computer. */
function originOf(s: BrowserRow): BrowserOrigin {
  return { site: s.browser.site, device: `${s.browser.browser_name} on ${s.browser.device_name}` };
}

/** Stands where a PC would for a chat tab's page. It is not a PC and appears in no list of PCs. */
function browserAsPc(s: BrowserRow, origin: BrowserOrigin): PcView {
  return {
    device_id: s.pc_device_id,
    name: origin.device,
    platform: 'other',
    paired_at: s.synced_at,
    last_sync_at: s.synced_at,
    connection: 'online',
    away: false,
    revoked: false,
  };
}

/** The open wait of each session (the oldest, if a session somehow has two). */
function waitsBySession(waits: QueueWait[]): Map<string, WaitSnapshot> {
  const out = new Map<string, QueueWait>();
  for (const w of waits) {
    const key = `${w.pc_device_id}/${w.session_id}`;
    const prev = out.get(key);
    if (!prev || w.opened_at < prev.opened_at) out.set(key, w);
  }
  return new Map([...out].map(([k, w]) => [k, toWait(w)]));
}

/** What the replies list proves about one signing key. Replies arrive newest first. */
function evidenceFor(deviceId: Uuid, replies: ReplyInfo[]) {
  let lastUsed: UnixSeconds | null = null;
  const trusted: Uuid[] = [];
  const untrusted: Uuid[] = [];
  const decided = new Set<Uuid>();
  for (const r of replies) {
    if (r.device_id !== deviceId) continue;
    lastUsed ??= r.created_at;
    if (decided.has(r.pc_device_id)) continue;
    if (r.status === 'delivered') {
      trusted.push(r.pc_device_id);
      decided.add(r.pc_device_id);
    } else if (r.status === 'rejected' && r.reason === 'unknown_device') {
      untrusted.push(r.pc_device_id);
      decided.add(r.pc_device_id);
    }
  }
  return { lastUsed, trusted, untrusted };
}

// Echo of what was sent, kept on this device only (this tab's memory and sessionStorage). The
// server never returns reply text, and wipes the signed copy once the PC has it.
const ECHO_PREFIX = `${BRAND.storagePrefix}-echo-`;
const echoes = new Map<string, string>();

function rememberEcho(replyId: Uuid, text: string | undefined) {
  if (!text) return;
  echoes.set(replyId, text);
  try {
    sessionStorage.setItem(ECHO_PREFIX + replyId, text);
  } catch {
    // Storage full or blocked: the in-memory copy still serves this page.
  }
}

function recallEcho(replyId: Uuid): string | undefined {
  const mem = echoes.get(replyId);
  if (mem) return mem;
  try {
    return sessionStorage.getItem(ECHO_PREFIX + replyId) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Server delivery states to the phone's three, with the wording keys from src/lib/reasons.ts. */
function toReplyStatus(r: ReplyInfo): ReplyStatusView {
  const base = {
    reply_id: r.reply_id,
    session_id: r.session_id,
    wait_event_id: r.wait_event_id,
    action: r.action,
    text: recallEcho(r.reply_id),
    sent_at: r.created_at,
    updated_at: r.settled_at ?? r.created_at,
  };
  switch (r.status) {
    case 'queued':
      return { ...base, state: 'queued' };
    case 'delivered':
      return { ...base, state: 'delivered' };
    case 'rejected':
      return { ...base, state: 'refused', ...(r.reason ? { reason: r.reason } : {}) };
    case 'expired':
      // Nobody collected it within its time.
      return { ...base, state: 'refused', reason: 'not_collected' };
    case 'withdrawn':
      // The wait closed before the PC collected it: "the session moved on".
      return { ...base, state: 'refused', reason: 'no_such_wait' };
  }
}

// The signed-in device's kind (phone or tablet) is not stored by the server; this browser
// remembers what it chose for itself.
const KIND_KEY = `${BRAND.storagePrefix}-device-kind`;

function rememberKind(deviceId: Uuid, kind: 'phone' | 'tablet') {
  try {
    localStorage.setItem(KIND_KEY, JSON.stringify({ device_id: deviceId, kind }));
  } catch {
    // Not important enough to fail pairing over.
  }
}

function recalledKind(deviceId: Uuid): SignerKind {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KIND_KEY) ?? 'null');
    if (v && typeof v === 'object' && (v as { device_id?: unknown }).device_id === deviceId) {
      const kind = (v as { kind?: unknown }).kind;
      if (kind === 'phone' || kind === 'tablet') return kind;
    }
  } catch {
    // Ignore unreadable storage.
  }
  return null;
}

function toQueueView(q: QueueResponse, proposed: number): QueueView {
  const now = q.server_time;
  const waits = waitsBySession(q.waits);
  const items: QueueItem[] = q.sessions.map((s) => ({
    session: toSessionView(s),
    pc_device_id: s.pc_device_id,
    wait: waits.get(`${s.pc_device_id}/${s.session_id}`) ?? null,
  }));
  for (const s of q.browser_sessions ?? []) items.push({ session: toSessionView(s), pc_device_id: s.pc_device_id, wait: null, browser: originOf(s) });
  return {
    server_time: now,
    backend: 'ok',
    requested_ms: requestedAt.get(q),
    pcs: q.pcs.map((p) => toPcView(p, now)),
    items,
    proposed_decisions: proposed,
    setup: setupFrom(q),
    reach_recheck_at: q.reach_recheck_at ?? null,
  };
}

// ---------------------------------------------------------------------------
// Queue and sessions
// ---------------------------------------------------------------------------

/** GET /api/v1/me/queue, plus the number of proposed decisions for the tab badge. */
export async function getQueue(): Promise<QueueView> {
  const [q, proposed] = await Promise.all([fetchQueue(), proposedCount().catch(() => proposedLast?.count ?? 0)]);
  return toQueueView(q, proposed);
}

/** GET /api/v1/me/queue, narrowed to one session (there is no per-session route). */
export async function getSession(sessionId: Uuid): Promise<SessionDetailView | null> {
  const [q, key] = await Promise.all([fetchQueue(), localKey()]);
  const s = q.sessions.find((x) => x.session_id === sessionId);
  if (!s) {
    const tab = q.browser_sessions?.find((x) => x.session_id === sessionId);
    if (!tab) return null;
    const origin = originOf(tab);
    return { server_time: q.server_time, session: toSessionView(tab), pc: browserAsPc(tab, origin), wait: null, last_reply: null, browser: origin };
  }
  const pcInfo = q.pcs.find((p) => p.device_id === s.pc_device_id);
  if (!pcInfo) return null;
  const now = q.server_time;
  const wait = waitsBySession(q.waits).get(`${s.pc_device_id}/${s.session_id}`) ?? null;

  const me = phoneForKey(q.phones, key);
  const forSession = q.replies.filter((r) => r.session_id === sessionId && r.pc_device_id === s.pc_device_id);
  const mine = me ? forSession.find((r) => r.device_id === me.device_id) : undefined;

  let closed: SessionDetailView['closed'];
  if (!wait) {
    const other = forSession.find((r) => r.status === 'delivered' && r.device_id !== me?.device_id);
    const at = other ? (other.settled_at ?? other.created_at) : 0;
    if (other && (!mine || other.created_at > mine.created_at) && now - at < ANSWERED_ELSEWHERE_WINDOW_S) {
      const by = q.phones.find((p) => p.device_id === other.device_id)?.name;
      closed = { reason: 'answered_elsewhere', ...(by ? { by } : {}), at };
    }
  }

  return {
    server_time: now,
    session: toSessionView(s),
    pc: toPcView(pcInfo, now),
    wait,
    ...(closed ? { closed } : {}),
    last_reply: mine ? toReplyStatus(mine) : null,
  };
}

/**
 * POST /api/v1/me/sessions/:id/mark. `finishedAt` is the finish the person saw; the server refuses
 * if the session finished again since (then `moved` is true: read the queue again, nothing else).
 * Never call it for a Needs you or Working session.
 */
export async function markSession(sessionId: Uuid, finishedAt: UnixSeconds, read: boolean): Promise<{ moved: boolean; unread_since: UnixSeconds | null }> {
  try {
    const r = await apiFetch<MarkResponse>('POST', `/me/sessions/${sessionId}/mark`, { action: read ? 'read' : 'unread', finished_at: finishedAt });
    invalidateQueue();
    return { moved: false, unread_since: r.unread_since };
  } catch (e) {
    if (e instanceof ApiError && e.errorCode === 'finish_moved_on') {
      invalidateQueue();
      return { moved: true, unread_since: null };
    }
    throw e;
  }
}

/** POST /api/v1/me/marks/read-all: marks every New and Failed result read (never a Needs you). */
export async function markAllRead(): Promise<number> {
  const r = await apiFetch<MarkAllResponse>('POST', '/me/marks/read-all', {});
  invalidateQueue();
  return r.marked;
}

/**
 * Builds the reply envelope, signs it on this device, then POST /api/v1/me/replies.
 * The text is kept in the returned status for this screen only; the cloud wipes it once the
 * PC has it.
 */
export async function sendReply(input: SendReplyInput, thisDeviceId: Uuid): Promise<ReplyStatusView> {
  const issued = nowSeconds();
  const envelope: ReplyEnvelope = {
    v: 1,
    reply_id: uuid(),
    device_id: thisDeviceId,
    pc_device_id: input.pc_device_id,
    session_id: input.session_id,
    wait_event_id: input.wait_event_id,
    // What this phone showed the person, so the PC can refuse if it uploaded something else.
    wait_digest: await waitDigest(input.wait),
    action: input.action,
    payload: input.payload,
    issued_at: issued,
    expires_at: issued + REPLY_LIFETIME_S,
  };
  const signed = await signEnvelope(envelope);
  const risky = input.action === 'permission_allow' && !!input.wait.detail.risk;
  const proof = risky ? await riskyProof(envelope) : deviceProof();
  const res = await apiFetch<ReplyResponse>('POST', '/me/replies', { envelope: signed.envelope, signature: signed.signature, ...(proof ? { proof } : {}) });
  invalidateQueue();
  rememberEcho(res.reply.reply_id, echoText(input.payload));
  return toReplyStatus(res.reply);
}

/** What this screen shows as "what you sent". Kept on the phone; never needed by the server. */
function echoText(payload: SendReplyInput['payload']): string | undefined {
  if (payload.text) return payload.text;
  if (payload.answers) return Object.values(payload.answers).join('\n');
  return undefined;
}

/** GET /api/v1/me/replies/:id  (queued -> delivered, or refused with a reason). Null if unknown. */
export async function getReplyStatus(replyId: Uuid): Promise<ReplyStatusView | null> {
  try {
    const res = await apiFetch<ReplyResponse>('GET', `/me/replies/${id(replyId)}`);
    if (res.reply.status !== 'queued') invalidateQueue();
    return toReplyStatus(res.reply);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/**
 * NOT AVAILABLE: the API has no route for this, by design so far. Away is decided on the PC
 * (`dashlamp away on|off`, or automatically after a few minutes without a prompt at the desk).
 * The Queue shows the PC's away state read-only. Always throws; nothing is changed.
 */
export async function setAway(_pcId: Uuid, _away: boolean): Promise<void> {
  throw new ApiError('not_available', `Away is set on the PC itself: run ${BRAND.cli} away on (or off) there.`);
}

// ---------------------------------------------------------------------------
// Conversations (sealed on the PC for this device; the server only relays them)
// ---------------------------------------------------------------------------

/**
 * Makes sure this device has a reading key and the server holds it: PUT
 * /api/v1/me/devices/:id/reading-key. 'not_paired' when this browser is not a live paired device.
 * Never throws.
 */
export async function ensureConversationKey(): Promise<'ready' | 'not_paired' | 'failed'> {
  try {
    const deviceId = await liveDeviceHere();
    if (!deviceId) return 'not_paired';
    const ok = await ensureReadingKey(deviceId, async (body) => {
      await apiFetch<{ device_id: Uuid }>('PUT', `/me/devices/${id(deviceId)}/reading-key`, body);
    });
    return ok ? 'ready' : 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * POST /api/v1/me/looking: says a person is looking at this page right now, so the PC checks for
 * news every two seconds for a minute and a half (src/lib/presence.ts). Changes nothing else.
 */
export async function postLooking(): Promise<void> {
  await apiFetch<{ looking_until: UnixSeconds }>('POST', '/me/looking', {});
}

/**
 * POST /api/v1/me/sessions/:id/conversation: asks the session's PC for a page that ends before
 * turn `before` (null for the newest). The PC answers through the cloud a moment later.
 */
export async function requestConversation(sessionId: Uuid, before: number | null): Promise<PageAsk> {
  return apiFetch<PageAsk & { pc_device_id: Uuid }>('POST', `/me/sessions/${id(sessionId)}/conversation`, { before });
}

/**
 * GET /api/v1/me/sessions/:id/conversation, with every sealed page opened here. A page that will
 * not open (not sealed for this device, altered, or for another position) is left out. The text
 * is returned to the caller and kept nowhere else.
 */
export async function getConversation(sessionId: Uuid): Promise<ConversationView> {
  const [res, deviceId] = await Promise.all([
    apiFetch<ConversationListResponse>('GET', `/me/sessions/${id(sessionId)}/conversation`),
    liveDeviceHere(),
  ]);
  const pages: OpenedPage[] = [];
  let unreadable = 0;
  let refused = 0;
  // Once this device holds the computer's keys, only what that computer signed is shown.
  const pin = deviceId ? await readPcPin(res.pc_device_id).catch(() => null) : null;
  for (const p of res.pages) {
    try {
      if (!deviceId) throw new Error('no device');
      const context = conversationContext({ session_id: sessionId, pc_device_id: res.pc_device_id, first: p.first, total: p.total });
      if (!(await fromThatPc(pin, 'conversation', context, p.sealed, p.signature))) {
        refused++;
        continue;
      }
      const text = await openConversationSealed(p.sealed, deviceId, context);
      const page: unknown = JSON.parse(text);
      if (!isConversationPage(page) || page.first !== p.first || page.total !== p.total) throw new Error('page does not match');
      pages.push({ page, uploaded_at: p.uploaded_at, ...(p.answers !== undefined ? { answers: p.answers } : {}) });
    } catch {
      unreadable++;
    }
  }
  let made: ConversationView['made'] = null;
  if (res.files && deviceId) {
    try {
      const context = madeListContext({ session_id: sessionId, pc_device_id: res.pc_device_id });
      if (!(await fromThatPc(pin, 'made-list', context, res.files.sealed, res.files.signature))) {
        refused++;
        throw new Error('not signed by that computer');
      }
      const list: unknown = JSON.parse(await openConversationSealed(res.files.sealed, deviceId, context));
      if (isMadeList(list)) made = { files: list.files, more: list.more, uploaded_at: res.files.uploaded_at };
    } catch {
      // Not sealed for this device, or altered: no files are shown.
    }
  }
  return { pc_device_id: res.pc_device_id, pages, pending: Boolean(res.pending), unreadable, refused, made };
}

// ---------------------------------------------------------------------------
// Files a session made (sealed on the PC; asked for by id, one at a time)
// ---------------------------------------------------------------------------

/** POST /api/v1/me/sessions/:id/files/:file_id: asks the session's PC for one file. */
export async function requestFile(sessionId: Uuid, fileId: Uuid): Promise<void> {
  await apiFetch<{ pc_device_id: Uuid }>('POST', `/me/sessions/${id(sessionId)}/files/${id(fileId)}`, {});
}

/** GET the same path: how much of the file has arrived. */
export async function getFileStatus(sessionId: Uuid, fileId: Uuid): Promise<FileStatus> {
  return apiFetch<FileStatus>('GET', `/me/sessions/${id(sessionId)}/files/${id(fileId)}`);
}

/** GET one sealed chunk. */
export async function getFileChunk(sessionId: Uuid, fileId: Uuid, part: number): ReturnType<FileFetchDeps['chunk']> {
  return apiFetch<Awaited<ReturnType<FileFetchDeps['chunk']>>>('GET', `/me/sessions/${id(sessionId)}/files/${id(fileId)}/chunks/${part}`);
}

/** Opens one sealed chunk with this device's reading key. */
export async function openFileChunk(sealed: unknown, context: string): Promise<Uint8Array> {
  const deviceId = await liveDeviceHere();
  if (!deviceId) throw new Error('This device is not paired.');
  return openConversationSealedBytes(sealed, deviceId, context);
}

// ---------------------------------------------------------------------------
// A computer's keys, and adding files (signed here, sealed to the computer; the computer decides)
// ---------------------------------------------------------------------------

/** Where this device stands with a computer's published keys. */
export async function pcTrustFor(pcDeviceId: Uuid, published: unknown): Promise<PcTrust> {
  return pcTrust(published, await readPcPin(pcDeviceId).catch(() => null));
}

/** The person's answer to "Does this match the code on that computer?" */
export async function answerPcCode(pcDeviceId: Uuid, trust: PcTrust, matches: boolean): Promise<void> {
  if (trust.state === 'no_keys') return;
  // With the lock on, saying a code matches takes one more fingerprint or face.
  const check = matches ? await checkHeader('POST', '/me/lock/confirm', { kind: 'pc-code', pc_device_id: pcDeviceId, code: trust.code }) : undefined;
  if (check) await apiFetch('POST', '/me/lock/confirm', { kind: 'pc-code', pc_device_id: pcDeviceId, code: trust.code }, check);
  await writePcPin(pcDeviceId, { code: trust.code, keys: trust.keys, ...(matches ? {} : { declined: true as const }) });
}

/** Forgets an earlier answer, so the question is asked again. */
export async function forgetPcCode(pcDeviceId: Uuid): Promise<void> {
  await writePcPin(pcDeviceId, null);
}

/** What one send of added files calls. Throws when this device is not paired. */
export async function dropCalls(): Promise<Pick<DropDeps, 'deviceId' | 'sign' | 'declare' | 'chunk' | 'get' | 'withdraw'>> {
  const deviceId = await liveDeviceHere();
  if (!deviceId) throw new ApiError('not_paired', 'This device is not paired. Pair it on the Devices page first.', 0);
  return {
    deviceId,
    sign: async (drop) => {
      const signed = await signFileDropHere(drop);
      const proof = deviceProof();
      return proof ? { ...signed, proof } : signed;
    },
    declare: (body) => apiFetch<DropResponse>('POST', '/me/drops', body),
    chunk: (requestId, body) => apiFetch<DropResponse>('POST', `/me/drops/${id(requestId)}/chunks`, body),
    get: (requestId) => apiFetch<DropResponse>('GET', `/me/drops/${id(requestId)}`),
    withdraw: (requestId) => apiFetch<DropResponse>('DELETE', `/me/drops/${id(requestId)}`),
  };
}

// ---------------------------------------------------------------------------
// Devices and pairing
// ---------------------------------------------------------------------------

/** GET /api/v1/me/queue (pcs, phones, recent replies) plus this browser's key from IndexedDB. */
export async function getDevices(): Promise<DevicesView> {
  const [q, key] = await Promise.all([fetchQueue(), localKey()]);
  const now = q.server_time;
  const pcs = q.pcs.map((p) => toPcView(p, now));
  const pcName = (pcId: Uuid) => pcs.find((p) => p.device_id === pcId)?.name ?? 'a removed PC';
  const mine = phoneForKey(q.phones, key);
  thisDeviceId = mine && !mine.revoked ? mine.device_id : null;

  const phones: PhoneView[] = q.phones
    .map((p): PhoneView => {
      const ev = evidenceFor(p.device_id, q.replies);
      return {
        device_id: p.device_id,
        kind: p.device_id === mine?.device_id ? recalledKind(p.device_id) : null,
        name: p.name,
        fingerprint: p.fingerprint,
        created_at: p.created_at,
        last_used_at: ev.lastUsed,
        revoked: p.revoked,
        trusted_by: ev.trusted,
        untrusted_by: ev.untrusted,
      };
    })
    .sort((a, b) => Number(a.revoked) - Number(b.revoked) || b.created_at - a.created_at);

  let this_device: ThisDevice | null = null;
  if (mine && key) {
    const ev = evidenceFor(mine.device_id, q.replies);
    this_device = {
      device_id: mine.device_id,
      kind: recalledKind(mine.device_id),
      name: mine.name,
      // Computed here from this browser's own key, never taken from the server: the person
      // compares it with what the PC computes from the key the server relayed.
      fingerprint: key.fingerprint,
      public_key_jwk: key.public_key_jwk,
      trusted_by: ev.trusted.map(pcName),
      untrusted_by: ev.untrusted.map(pcName),
      revoked: mine.revoked,
    };
  }
  return { pcs, phones, this_device, can_sign: canSignHere() };
}

/** Normalises what a person typed into the XXXX-XXXX pairing code, or explains what is wrong. */
export const PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function normalisePairCode(raw: string): { code: string; complete: boolean; badChars: string[] } {
  const upper = raw.toUpperCase().replace(/[\s-]/g, '');
  const badChars = [...new Set([...upper].filter((c) => !PAIR_ALPHABET.includes(c)))];
  const clean = [...upper].filter((c) => PAIR_ALPHABET.includes(c)).join('').slice(0, 8);
  const code = clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
  return { code, complete: clean.length === 8, badChars };
}

/**
 * Step 1 of approving a PC: POST /api/v1/me/pair/approve { code }. Shows which PC asked, before
 * anything is created. Wrong, expired and used codes come back as { ok: false }.
 */
export async function lookupPairCode(code: string): Promise<PairLookup> {
  try {
    const r = await apiFetch<PairLookupResponse>('POST', '/me/pair/approve', { code });
    return { ok: true, pc: { name: r.pairing.name, platform: platformOf(r.pairing.platform), expires_at: r.pairing.expires_at } };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.errorCode === 'pairing_code_not_found' || e.errorCode === 'invalid_pairing_code') return { ok: false, reason: 'wrong' };
      if (e.errorCode === 'pairing_code_expired') return { ok: false, reason: 'expired' };
      if (e.errorCode === 'pairing_code_used') return { ok: false, reason: 'used' };
    }
    throw e;
  }
}

/**
 * Step 2: POST /api/v1/me/pair/approve { code, confirm: true, name? }. Needs a recent sign-in.
 * `name`, when given, is what the person wants the PC called instead of the name it sent.
 */
export async function approvePairCode(code: string, name?: string): Promise<PcView> {
  const body = { code, confirm: true, ...(name !== undefined ? { name } : {}) };
  const r = await apiFetch<PairApprovedResponse>('POST', '/me/pair/approve', body, await checkHeader('POST', '/me/pair/approve', body));
  invalidateQueue();
  // A PC that was just approved has not claimed its token or synced yet.
  return {
    device_id: r.pc_device_id,
    name: r.name,
    platform: platformOf(r.platform),
    paired_at: nowSeconds(),
    last_sync_at: null,
    connection: 'never_synced',
    away: false,
    revoked: false,
  };
}

/** Said when this browser has just been paired, so the lock can be offered. */
export const PAIRED_EVENT = 'dashlamp-paired';

function announcePaired(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PAIRED_EVENT));
}

/**
 * Creates this browser's signing key (non-extractable) and registers its public half:
 * POST /api/v1/me/devices { name, public_key_jwk }. Needs a recent sign-in.
 */
export async function pairThisDevice(name: string, kind: 'phone' | 'tablet'): Promise<ThisDevice> {
  const key = await createDeviceKey();
  const body = { name, public_key_jwk: key.public_key_jwk };
  const res = await apiFetch<DeviceRegisterResponse>('POST', '/me/devices', body, await checkHeader('POST', '/me/devices', body));
  invalidateQueue();
  rememberKind(res.device.device_id, kind);
  thisDeviceId = res.device.device_id;
  await carryLockTo(res.device.device_id);
  announcePaired();
  return {
    device_id: res.device.device_id,
    kind,
    name: res.device.name,
    fingerprint: key.fingerprint,
    public_key_jwk: key.public_key_jwk,
    trusted_by: [],
    untrusted_by: [],
    revoked: false,
  };
}

/**
 * PATCH /api/v1/me/devices/:id { name } (PCs only; never needs a recent sign-in). Returns the name
 * as the server stored it, with spaces at either end dropped.
 */
export async function renamePc(deviceId: Uuid, name: string): Promise<string> {
  const r = await apiFetch<DeviceRenameResponse>('PATCH', `/me/devices/${id(deviceId)}`, { name });
  invalidateQueue();
  return r.name;
}

/**
 * DELETE /api/v1/me/devices/:id (a phone or a PC; never needs a recent sign-in). Revoking this
 * browser's own registration also deletes its now useless key, so it can pair again cleanly.
 */
export async function revokeDevice(deviceId: Uuid): Promise<void> {
  await apiFetch<{ device_id: Uuid; revoked: true }>('DELETE', `/me/devices/${id(deviceId)}`);
  invalidateQueue();
  if (deviceId === thisDeviceId) {
    thisDeviceId = null;
    await forgetDeviceKey().catch(() => {});
    // The server deleted its notification address with it; drop the browser's copy too.
    forgetWanted();
    await unsubscribe();
  }
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

/** The live (not revoked) phone this browser is registered as, from its own key; or null. */
async function liveDeviceHere(): Promise<Uuid | null> {
  const [q, key] = await Promise.all([fetchQueue(), localKey()]);
  const mine = phoneForKey(q.phones, key);
  return mine && !mine.revoked ? mine.device_id : null;
}

const DEFAULT_PREFS: NotifyPrefs = { level1: true, level2: true, atDesk: false, showQuestion: true, quiet: null, muted: [], watch: [] };

/** GET /api/v1/me/notify-prefs/:device_id for this browser's own paired phone. Works with or without push. */
export async function getNotifyPrefs(): Promise<NotifyPrefsView> {
  const deviceId = await liveDeviceHere();
  if (!deviceId) return { paired: false, prefs: DEFAULT_PREFS };
  const r = await apiFetch<NotifyPrefsResponse>('GET', `/me/notify-prefs/${deviceId}`);
  return { paired: true, prefs: r.prefs };
}

/** PUT /api/v1/me/notify-prefs/:device_id with the whole prefs object. Returns what the server stored. */
export async function saveNotifyPrefs(prefs: NotifyPrefs): Promise<NotifyPrefs> {
  const deviceId = await liveDeviceHere();
  if (!deviceId) throw new ApiError('not_paired', 'This device is not paired, so there is nothing to save these for.', 0);
  const r = await apiFetch<NotifyPrefsResponse>('PUT', `/me/notify-prefs/${deviceId}`, prefs);
  return r.prefs;
}

/** True when the server holds exactly this browser's current address for `deviceId`. */
async function serverHolds(info: NotificationsResponse, deviceId: Uuid, sub: PushSubscription | null): Promise<boolean> {
  if (!sub) return false;
  const hash = await sha256Hex(sub.endpoint);
  return info.subscriptions.some((s) => s.device_id === deviceId && s.endpoint_hash === hash);
}

/** GET /api/v1/me/notifications, plus what this browser can do and what the person allowed. */
export async function getNotifications(): Promise<NotificationsView> {
  const platform = devicePlatform();
  const info = await apiFetch<NotificationsResponse>('GET', '/me/notifications');
  if (!info.available || !info.public_key) return { state: 'unavailable', platform };
  const env = pushEnvironment();
  // Before "paired?": on an iPhone, pairing belongs in the Home Screen app, not in this tab.
  if (env === 'ios_install' || env === 'ios_other_browser') return { state: env, platform };
  const deviceId = await liveDeviceHere();
  if (!deviceId) return { state: 'not_paired', platform };
  if (env !== 'supported') return { state: 'unsupported', platform };
  const allowed = permission();
  if (allowed === 'denied') return { state: 'blocked', platform };
  if (allowed !== 'granted') return { state: 'off', platform };
  const sub = await existingSubscription().catch(() => null);
  return { state: (await serverHolds(info, deviceId, sub)) ? 'on' : 'off', platform };
}

/**
 * Makes this browser's address for the server's key, signs it with this device's key and
 * registers it: POST /api/v1/me/notifications.
 */
async function registerHere(deviceId: Uuid, serverKey: string): Promise<void> {
  const send = async (sub: PushSubscription) => {
    const statement = { device_id: deviceId, ...subscriptionKeys(sub), issued_at: nowSeconds() };
    const signature = await signStatement(notifyRegistrationText(statement));
    await apiFetch<NotificationSubscribeResponse>('POST', '/me/notifications', { ...statement, signature });
  };
  const fresh = async () => {
    try {
      return await subscribe(serverKey);
    } catch {
      throw new ApiError('subscribe_failed', 'This browser could not set up notifications. Try again in a moment; if it keeps failing, use a current Chrome, Edge, Firefox or Safari.');
    }
  };
  const sub = await fresh();
  try {
    await send(sub);
  } catch (e) {
    // The browser's address is still registered to another account that was used in this browser
    // before. A new address belongs to this device alone.
    if (!(e instanceof ApiError && e.errorCode === 'notifications_address_taken')) throw e;
    await sub.unsubscribe().catch(() => false);
    await send(await fresh());
  }
}

/**
 * Turns notifications on for this device. Call it straight from a button press: the first thing
 * it does is ask the browser for permission, which browsers allow only in answer to a tap.
 * Returns the new state ('blocked' if the person said no, 'off' if they closed the question).
 */
export async function turnOnNotifications(): Promise<NotificationsView> {
  const answer = await askPermission();
  const platform = devicePlatform();
  if (answer === 'denied') return { state: 'blocked', platform };
  if (answer !== 'granted') return { state: 'off', platform };
  const [info, deviceId] = await Promise.all([apiFetch<NotificationsResponse>('GET', '/me/notifications'), liveDeviceHere()]);
  if (!info.available || !info.public_key) return { state: 'unavailable', platform };
  if (!deviceId) return { state: 'not_paired', platform };
  await registerHere(deviceId, info.public_key);
  rememberWanted(deviceId);
  return { state: 'on', platform };
}

/** POST /api/v1/me/notifications/:id/test: one visible push to this phone, to see it arrive. */
export async function sendTestNotification(): Promise<{ sent: boolean; reason: string | null }> {
  const deviceId = await liveDeviceHere();
  if (!deviceId) return { sent: false, reason: 'not_paired' };
  const r = await apiFetch<{ device_id: Uuid; sent: boolean; reason: string | null }>('POST', `/me/notifications/${id(deviceId)}/test`, {});
  return { sent: r.sent, reason: r.reason };
}

/** DELETE /api/v1/me/notifications/:id for this device, then drops the browser's address. */
export async function turnOffNotifications(): Promise<NotificationsView> {
  const deviceId = (await liveDeviceHere()) ?? wantedDevice();
  if (deviceId) await apiFetch<{ device_id: Uuid; notifications: false }>('DELETE', `/me/notifications/${id(deviceId)}`);
  forgetWanted();
  await unsubscribe();
  return getNotifications();
}

/**
 * For a device that turned notifications on in this browser: when the app opens or comes back,
 * renew the registration if the browser changed or lost its address (iPhones can do that without
 * telling the page), or the server lost it (a push service said it was gone), or the server's key
 * changed. Never asks the person anything and never throws.
 */
export async function keepNotificationsCurrent(): Promise<void> {
  try {
    const wanted = wantedDevice();
    if (!wanted || pushEnvironment() !== 'supported' || permission() !== 'granted') return;
    const [info, deviceId] = await Promise.all([apiFetch<NotificationsResponse>('GET', '/me/notifications'), liveDeviceHere()]);
    if (!info.available || !info.public_key) return;
    if (!deviceId) {
      // Revoked or unpaired: the server already dropped its address.
      forgetWanted();
      await unsubscribe();
      return;
    }
    const sub = await existingSubscription();
    if (deviceId === wanted && sub && serverKeyOf(sub) === info.public_key && (await serverHolds(info, deviceId, sub))) return;
    await registerHere(deviceId, info.public_key);
    rememberWanted(deviceId);
  } catch {
    // The next open tries again.
  }
}

/**
 * Before signing out: this device stops getting notifications, which would otherwise keep showing
 * session titles to whoever holds it. Best effort, at most about two seconds; never throws.
 */
export async function forgetNotificationsHere(): Promise<void> {
  const deviceId = wantedDevice();
  forgetWanted();
  const work = (async () => {
    if (deviceId) await apiFetch('DELETE', `/me/notifications/${id(deviceId)}`).catch(() => undefined);
    await unsubscribe();
  })();
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 2000))]);
}

// ---------------------------------------------------------------------------
// Rules and decisions
// ---------------------------------------------------------------------------

function toRule(r: RuleInfo): StandingRule {
  return { rule_id: r.rule_id, project_slug: r.project_slug, body: r.body, priority: r.priority, enabled: r.enabled };
}

/** GET /api/v1/me/rules, plus the project names seen in the queue (for the "Applies to" list). */
export async function getRules(): Promise<RulesView> {
  const [r, q] = await Promise.all([apiFetch<RulesResponse>('GET', '/me/rules'), fetchQueue().catch(() => null)]);
  const projects = new Set<string>(q?.sessions.map((s) => s.project_slug) ?? []);
  for (const rule of r.rules) if (rule.project_slug !== null) projects.add(rule.project_slug);
  return {
    rules: r.rules.map(toRule),
    projects: [...projects].sort(),
    limits: { global: r.limits.enabled_per_scope, perProject: r.limits.enabled_per_scope, bodyChars: r.limits.body_chars },
  };
}

/**
 * POST /api/v1/me/rules, or PATCH /api/v1/me/rules/:id (body and on/off only: the server does not
 * move a rule to another project). Needs a recent sign-in.
 */
export async function saveRule(input: RuleInput): Promise<StandingRule> {
  if (input.rule_id) {
    const path = `/me/rules/${id(input.rule_id)}`;
    const patch = { body: input.body, enabled: input.enabled };
    const r = await apiFetch<RuleResponse>('PATCH', path, patch, await checkHeader('PATCH', path, patch));
    return toRule(r.rule);
  }
  const body = { project_slug: input.project_slug, body: input.body, enabled: input.enabled };
  const r = await apiFetch<RuleResponse>('POST', '/me/rules', body, await checkHeader('POST', '/me/rules', body));
  return toRule(r.rule);
}

/** DELETE /api/v1/me/rules/:id. Needs a recent sign-in. */
export async function deleteRule(ruleId: Uuid): Promise<void> {
  const path = `/me/rules/${id(ruleId)}`;
  await apiFetch<{ rule_id: Uuid; deleted: true }>('DELETE', path, undefined, await checkHeader('DELETE', path));
}

/** GET /api/v1/me/decisions (newest 200). */
export async function getDecisions(): Promise<DecisionView[]> {
  const r = await apiFetch<DecisionsResponse>('GET', '/me/decisions?limit=200');
  const summaryOf = new Map(r.decisions.map((d) => [d.decision_id, d.summary]));
  proposedLast = { at: Date.now(), count: r.decisions.filter((d) => d.status === 'PROPOSED').length };
  return r.decisions.map((d): DecisionView => {
    const replacedBy = d.superseded_by ? summaryOf.get(d.superseded_by) : undefined;
    return {
      decision_id: d.decision_id,
      project_slug: d.project_slug,
      scope: d.scope,
      status: d.status,
      summary: d.summary,
      proposed_by: { kind: d.source === 'web' ? 'person' : 'mcp' },
      proposed_at: d.created_at,
      ...(d.decided_at !== null ? { decided_at: d.decided_at } : {}),
      ...(replacedBy !== undefined ? { replaced_by_summary: replacedBy } : {}),
    };
  });
}

async function decide(decisionId: Uuid, action: 'approve' | 'kill' | 'supersede', body: Record<string, unknown>): Promise<void> {
  try {
    await apiFetch('POST', `/me/decisions/${id(decisionId)}/${action}`, body);
  } finally {
    proposedLast = null;
    proposedInFlight = null;
  }
}

/** POST /api/v1/me/decisions/:id/approve */
export async function approveDecision(decisionId: Uuid): Promise<void> {
  await decide(decisionId, 'approve', {});
}

/** POST /api/v1/me/decisions/:id/kill */
export async function killDecision(decisionId: Uuid): Promise<void> {
  await decide(decisionId, 'kill', {});
}

/** POST /api/v1/me/decisions/:id/supersede { summary } */
export async function supersedeDecision(decisionId: Uuid, summary: string): Promise<void> {
  await decide(decisionId, 'supersede', { summary });
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

/** Derived from GET /api/v1/me/queue (see setupFrom). */
export async function getSetup(): Promise<SetupSummary> {
  return setupFrom(await fetchQueue());
}

/**
 * NOT AVAILABLE: the API has no way to ask a PC for a test question. The setup step is completed
 * by answering any real session from a paired phone instead. Always throws; nothing is sent.
 */
export async function runTestReply(): Promise<void> {
  throw new ApiError('not_available', 'A built-in test question is not available yet. Answer any session from this device instead.');
}

/**
 * Re-reads devices. Trust is decided on the PC, which does not report it; this app can only see
 * it once a PC has accepted a reply signed here.
 */
export async function checkTrust(): Promise<DevicesView> {
  invalidateQueue();
  return getDevices();
}

/**
 * NOT AVAILABLE: the API has no route to delete an account's data. Always throws; nothing is
 * deleted. (Revoking a device works and takes effect at once.)
 */
export async function deleteAllCloudData(): Promise<void> {
  throw new ApiError('not_available', 'Deleting all your data from here is not available yet. Nothing was deleted.');
}

// ---------------------------------------------------------------------------
// Starting a session on a computer (signed on this device; the computer decides)
// ---------------------------------------------------------------------------

/** The computers, and the folders each has shared with this device. */
export async function getStartView(): Promise<StartView> {
  const [q, key] = await Promise.all([fetchQueue(), localKey()]);
  const me = phoneForKey(q.phones, key);
  const computers = q.pcs.filter((p) => !p.revoked).map((p) => ({ device_id: p.device_id, name: p.name, folders: null as StartView['computers'][number]['folders'] }));
  if (!me || me.revoked) return { paired: false, computers };
  // The computer seals its folder list for this device's reading key, so the key must be there first.
  await ensureConversationKey();
  const { folders } = await apiFetch<FoldersResponse>('GET', '/me/folders');
  for (const c of computers) {
    const list = folders.find((f) => f.pc_device_id === c.device_id);
    if (!list) continue;
    try {
      const opened: unknown = JSON.parse(await openConversationSealed(list.sealed, me.device_id, folderListContext({ pc_device_id: c.device_id })));
      if (isFolderList(opened)) c.folders = opened.folders.map((f) => ({ id: f.id, label: f.label }));
    } catch {
      // Sealed before this device was added: the computer sends a new one at its next check-in.
    }
  }
  return { paired: true, computers };
}

/** Signs the request on this device and sends it to the computer. */
export async function sendStart(input: { pc_device_id: Uuid; folder_id: Uuid; text: string }): Promise<StartResponse> {
  const key = await localKey();
  const me = phoneForKey((await fetchQueue()).phones, key);
  if (!me || me.revoked) throw new ApiError('not_paired', 'This device is not paired. Pair it on the Devices page first.');
  const issued = nowSeconds();
  const pc = (await fetchQueue()).pcs.find((p) => p.device_id === input.pc_device_id);
  const trust = await pcTrustFor(input.pc_device_id, pc?.keys);
  if (trust.state === 'changed') throw new ApiError('pc_keys_changed', changedKeysWords(pc?.name ?? 'that computer'), 0);
  const who = { request_id: uuid(), device_id: me.device_id, pc_device_id: input.pc_device_id, folder_id: input.folder_id };
  // With the computer's keys confirmed, the words are sealed to it; otherwise they go as before.
  const words =
    trust.state === 'pinned'
      ? { v: 2 as const, text: '', sealed_text: await sealFor([{ device_id: input.pc_device_id, reading_key_jwk: trust.keys.opening_jwk }], input.text, startTextContext(who)) }
      : { v: 1 as const, text: input.text };
  const signed = await signStartHere({ purpose: START_PURPOSE, ...who, ...words, issued_at: issued, expires_at: issued + START_LIFETIME_SECONDS });
  const proof = deviceProof();
  return apiFetch<StartResponse>('POST', '/me/starts', { start: signed.start, signature: signed.signature, ...(proof ? { proof } : {}) });
}

/** Who is asking which PC, for a request signed on this device. */
async function askFrom(pcDeviceId: Uuid): Promise<{ request_id: Uuid; device_id: Uuid; pc_device_id: Uuid; v: 1; issued_at: number }> {
  const key = await localKey();
  const me = phoneForKey((await fetchQueue()).phones, key);
  if (!me || me.revoked) throw new ApiError('not_paired', 'This device is not paired. Pair it on the Devices page first.');
  return { v: 1, request_id: uuid(), device_id: me.device_id, pc_device_id: pcDeviceId, issued_at: nowSeconds() };
}

/** Asks a PC to end a session that was started from a device. */
export async function askEndSession(pcDeviceId: Uuid, sessionId: Uuid): Promise<AskResponse> {
  const who = await askFrom(pcDeviceId);
  const signed = await signEndHere({ ...who, purpose: END_PURPOSE, session_id: sessionId, expires_at: who.issued_at + END_LIFETIME_SECONDS });
  const proof = deviceProof();
  return apiFetch<AskResponse>('POST', '/me/asks', { end: signed.end, signature: signed.signature, ...(proof ? { proof } : {}) });
}

/** Asks a PC to show its code on its own screen. */
export async function askShowCode(pcDeviceId: Uuid): Promise<AskResponse> {
  const who = await askFrom(pcDeviceId);
  const signed = await signShowCodeHere({ ...who, purpose: SHOW_CODE_PURPOSE, expires_at: who.issued_at + SHOW_CODE_LIFETIME_SECONDS });
  return apiFetch<AskResponse>('POST', '/me/asks', { show_code: signed.show_code, signature: signed.signature });
}

export async function getAsk(requestId: Uuid): Promise<AskResponse> {
  const r = await apiFetch<AskResponse>('GET', `/me/asks/${id(requestId)}`);
  if (r.status === 'done') invalidateQueue();
  return r;
}

export async function getStart(requestId: Uuid): Promise<StartResponse> {
  const r = await apiFetch<StartResponse>('GET', `/me/starts/${id(requestId)}`);
  if (r.status === 'started') invalidateQueue();
  return r;
}

export async function withdrawStart(requestId: Uuid): Promise<StartResponse> {
  const r = await apiFetch<StartResponse>('DELETE', `/me/starts/${id(requestId)}`);
  if (r.status === 'started') invalidateQueue();
  return r;
}
