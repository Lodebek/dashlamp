/**
 * Test harness: an in-memory PostgreSQL (PGlite) with the real migrations, the real API, dev
 * sign-in, a clock the tests move, and helpers that drive the API exactly as the phone, the PC
 * and an MCP client would. Nothing here reaches into the server's internals except where a test
 * says so (inspecting stored rows to prove something was wiped).
 */
import {
  exportPublicJwk,
  fingerprint,
  generatePairingCode,
  generatePollSecret,
  generateSigningKeyPair,
  sha256Hex,
  signEnvelope,
  uuid,
  waitDigest,
  type PcSyncRequest,
  type PublicKeyJwk,
  type ReplyAction,
  type ReplyPayload,
  type SessionSnapshot,
  type SignedReply,
  type WaitKind,
  type WaitSnapshot,
} from '@dashlamp/core';
import { createApi, type Api } from '../src/api.js';
import { createDevAuth, type DevAuth } from '../src/auth/dev.js';
import type { Logger, ServerConfig } from '../src/context.js';
import { applyMigrations } from '../src/db/migrate.js';
import { ensureDevUser } from '../src/data/platform.js';
import { createPgliteDb, type PgliteDb } from '../src/db/pglite.js';
import type { Db, QueryResult } from '../src/db/types.js';

export const PEPPER = 'test-pepper-0123456789-abcdefghijklmnopqrstuvwxyz';
export const BASE = 'http://dashlamp.test';
/** 2026-12-19T12:00:00Z */
export const T0 = 1_797_681_600;

export async function migratedDb(options: { trigram?: boolean } = {}): Promise<PgliteDb> {
  const db = await createPgliteDb(options);
  await applyMigrations(db, { shim: true });
  return db;
}

/** Wraps a Db and counts every call that would reach the database. */
export interface CountingDb extends Db {
  count: number;
  reset(): void;
}

export function countingDb(inner: Db): CountingDb {
  const spy: CountingDb = {
    count: 0,
    reset() {
      spy.count = 0;
    },
    async query<T>(sql: string, params?: readonly unknown[]): Promise<QueryResult<T>> {
      spy.count++;
      return inner.query<T>(sql, params);
    },
    async exec(script: string) {
      spy.count++;
      return inner.exec(script);
    },
    async transaction<R>(fn: (tx: Db) => Promise<R>): Promise<R> {
      spy.count++;
      return inner.transaction(async (tx) => fn(countingWrap(tx, spy)));
    },
    close: () => inner.close(),
  };
  return spy;
}

function countingWrap(tx: Db, spy: CountingDb): Db {
  return {
    async query<T>(sql: string, params?: readonly unknown[]) {
      spy.count++;
      return tx.query<T>(sql, params);
    },
    async exec(script: string) {
      spy.count++;
      return tx.exec(script);
    },
    transaction: (fn) => tx.transaction(fn),
    close: () => tx.close(),
  };
}

export interface CallResult<T = any> {
  status: number;
  body: T;
  text: string;
  headers: Headers;
}

export interface Phone {
  deviceId: string;
  name: string;
  keys: CryptoKeyPair;
  jwk: PublicKeyJwk;
  fingerprint: string;
}

export interface Pc {
  pcId: string;
  token: string;
  name: string;
}

export type As =
  | { user: string; authenticatedAt?: number }
  | { token: string }
  | { headers: Record<string, string> }
  | undefined;

export interface Harness {
  db: PgliteDb;
  spy: CountingDb;
  api: Api;
  auth: DevAuth;
  /** Current time, unix seconds. */
  now(): number;
  advance(seconds: number): void;
  call<T = any>(method: string, path: string, opts?: { as?: As; body?: unknown; rawBody?: string; headers?: Record<string, string>; address?: string }): Promise<CallResult<T>>;
  user(id: string): Promise<string>;
  pairPc(user: string, name?: string, platform?: string): Promise<Pc>;
  pairPhone(user: string, name?: string): Promise<Phone>;
  mcpToken(user: string, label?: string): Promise<string>;
  /** The response body is typed loosely: tests read both successes and error envelopes from it. */
  sync(pc: Pc, body?: Partial<PcSyncRequest>): Promise<CallResult>;
  sign(phone: Phone, target: ReplyTarget, opts?: SignOptions): Promise<SignedReply>;
  /** Run SQL directly as the admin login (bypasses RLS), for inspecting stored state. */
  sql<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export interface ReplyTarget {
  pcId: string;
  sessionId: string;
  waitEventId: string;
}

export interface SignOptions {
  /** Default: waitDigest of the wait as the server stores it (what the phone would be shown); a dummy if there is none. */
  waitDigest?: string;
  action?: ReplyAction;
  payload?: ReplyPayload;
  issuedAt?: number;
  lifetime?: number;
  replyId?: string;
}

export async function harness(
  options: { config?: Partial<ServerConfig>; trigram?: boolean; log?: Logger; onMarkBehind?: (ownerId: string, mark: number) => void } = {},
): Promise<Harness> {
  const db = await migratedDb(options.trigram === undefined ? {} : { trigram: options.trigram });
  const spy = countingDb(db);
  let nowMs = T0 * 1000;
  const clock = () => nowMs;
  const auth = createDevAuth({ secret: 'dev-secret-for-tests-only-0123456789', clock });
  const api = createApi({ db: spy, auth, clock, config: { tokenPepper: PEPPER, ...options.config }, ...(options.log ? { log: options.log } : {}), ...(options.onMarkBehind ? { onMarkBehind: options.onMarkBehind } : {}) });

  async function headersFor(as: As): Promise<Record<string, string>> {
    if (!as) return {};
    if ('user' in as) return auth.headersFor(as.user, as.authenticatedAt ?? Math.floor(nowMs / 1000));
    if ('token' in as) return { authorization: `Bearer ${as.token}` };
    return as.headers;
  }

  const h: Harness = {
    db,
    spy,
    api,
    auth,
    now: () => Math.floor(nowMs / 1000),
    advance(seconds: number) {
      nowMs += seconds * 1000;
    },
    async call(method, path, opts = {}) {
      const headers: Record<string, string> = { ...(await headersFor(opts.as)), ...(opts.headers ?? {}) };
      let body: string | undefined;
      if (opts.rawBody !== undefined) body = opts.rawBody;
      else if (opts.body !== undefined) body = JSON.stringify(opts.body);
      if (body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['content-type'] = 'application/json';
      }
      const req = new Request(BASE + path, { method, headers, ...(body !== undefined ? { body } : {}) });
      const res = await api.handle(req, { clientAddress: opts.address ?? '198.51.100.7' });
      const text = await res.text();
      let parsed: any = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      return { status: res.status, body: parsed, text, headers: res.headers };
    },
    async user(id) {
      await ensureDevUser(db, id);
      return id;
    },
    async pairPc(user, name = 'Desk PC', platform = 'win32') {
      const code = generatePairingCode();
      const pollSecret = generatePollSecret();
      const start = await h.call('POST', '/api/v1/pair/start', {
        body: { name, platform, code_hash: await sha256Hex(code), poll_hash: await sha256Hex(pollSecret) },
        address: `pc-${uuid()}`,
      });
      if (start.status !== 201) throw new Error(`pair/start ${start.status} ${start.text}`);
      const approve = await h.call('POST', '/api/v1/me/pair/approve', { as: { user }, body: { code, confirm: true } });
      if (approve.status !== 201) throw new Error(`pair/approve ${approve.status} ${approve.text}`);
      const claim = await h.call('POST', '/api/v1/pair/claim', { body: { poll_secret: pollSecret }, address: `pc-${uuid()}` });
      if (claim.status !== 200 || claim.body.status !== 'approved') throw new Error(`pair/claim ${claim.status} ${claim.text}`);
      return { pcId: claim.body.pc_device_id, token: claim.body.token, name };
    },
    async pairPhone(user, name = 'Pixel 3') {
      const keys = await generateSigningKeyPair();
      const jwk = await exportPublicJwk(keys.publicKey);
      const res = await h.call('POST', '/api/v1/me/devices', { as: { user }, body: { name, public_key_jwk: jwk } });
      if (res.status !== 201) throw new Error(`devices ${res.status} ${res.text}`);
      return { deviceId: res.body.device.device_id, name, keys, jwk, fingerprint: await fingerprint(jwk) };
    },
    async mcpToken(user, label = 'Claude Code') {
      const res = await h.call('POST', '/api/v1/me/tokens', { as: { user }, body: { label } });
      if (res.status !== 201) throw new Error(`tokens ${res.status} ${res.text}`);
      return res.body.token;
    },
    async sync(pc, body = {}) {
      return h.call('POST', '/api/v1/pc/sync', {
        as: { token: pc.token },
        body: { away: true, sessions: [], waits: [], acks: [], have_event_seq: 0, ...body },
      });
    },
    async sign(phone, target, opts = {}) {
      const issuedAt = opts.issuedAt ?? h.now();
      const rows = await h.sql<{ session_id: string; kind: WaitKind; assistant_excerpt: string; detail_json: string; incomplete: boolean }>(
        'select session_id, kind, assistant_excerpt, detail_json, incomplete from public.waits where pc_device_id::text = $1 and wait_event_id::text = $2',
        [target.pcId, target.waitEventId],
      );
      const stored = rows[0];
      const digest =
        opts.waitDigest ??
        (stored
          ? await waitDigest({
              wait_event_id: target.waitEventId,
              session_id: stored.session_id,
              kind: stored.kind,
              assistant_excerpt: stored.assistant_excerpt,
              detail: JSON.parse(stored.detail_json),
              incomplete: stored.incomplete,
            })
          : '00'.repeat(32));
      return signEnvelope(
        {
          v: 1,
          reply_id: opts.replyId ?? uuid(),
          device_id: phone.deviceId,
          pc_device_id: target.pcId,
          session_id: target.sessionId,
          wait_event_id: target.waitEventId,
          wait_digest: digest,
          action: opts.action ?? 'reply',
          payload: opts.payload ?? { text: 'yes, use the second option' },
          issued_at: issuedAt,
          expires_at: issuedAt + (opts.lifetime ?? 600),
        },
        phone.keys.privateKey,
      );
    },
    async sql(text, params = []) {
      return (await db.query(text, params)).rows as any[];
    },
  };
  return h;
}

export function session(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    session_id: uuid(),
    adapter: 'claude-code',
    project_slug: 'dashlamp',
    title: 'Fix the login page',
    status: 'NEEDS_YOU',
    current_task: 'Waiting for an answer',
    last_event_seq: 0,
    updated_at: T0,
    ...overrides,
  };
}

export function wait(sessionId: string, overrides: Partial<WaitSnapshot> = {}): WaitSnapshot {
  return {
    wait_event_id: uuid(),
    session_id: sessionId,
    kind: 'stop',
    answerable: true,
    assistant_excerpt: 'I can use the first or the second option. Which one?',
    detail: {},
    redactions: [],
    incomplete: false,
    opened_at: T0,
    ...overrides,
  };
}

/**
 * A complete tenant: a user with a paired PC, a phone, two sessions (one waiting on a stop, one
 * on a permission), a rule, an active and a proposed decision, an MCP token and a queued reply.
 */
export interface Tenant {
  user: string;
  pc: Pc;
  phone: Phone;
  mcp: string;
  stopSession: SessionSnapshot;
  permSession: SessionSnapshot;
  stopWait: WaitSnapshot;
  permWait: WaitSnapshot;
  ruleId: string;
  activeDecisionId: string;
  proposedDecisionId: string;
  replyId: string;
  mcpTokenId: string;
}

export async function tenant(h: Harness, name: string): Promise<Tenant> {
  const user = await h.user(name);
  const pc = await h.pairPc(user, `${name}'s PC`);
  const phone = await h.pairPhone(user, `${name}'s phone`);
  const mcp = await h.mcpToken(user);
  const stopSession = session({ project_slug: `${name}-project`, title: `${name} stop session` });
  const permSession = session({ project_slug: `${name}-project`, title: `${name} permission session`, status: 'PERMISSION' });
  const stopWait = wait(stopSession.session_id);
  const permWait = wait(permSession.session_id, {
    kind: 'permission',
    assistant_excerpt: 'I want to delete the old migration files.',
    detail: { tool: 'Bash', summary: 'rm -rf migrations/old' },
  });
  const synced = await h.sync(pc, { sessions: [stopSession, permSession], waits: [stopWait, permWait] });
  if (synced.status !== 200) throw new Error(`sync ${synced.status} ${synced.text}`);

  const rule = await h.call('POST', '/api/v1/me/rules', { as: { user }, body: { body: `${name}: run the tests before committing` } });
  if (rule.status !== 201) throw new Error(`rule ${rule.status} ${rule.text}`);

  const propose = async (summary: string) => {
    const r = await h.call('POST', '/api/mcp', {
      as: { token: mcp },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_decision', arguments: { summary, project_slug: `${name}-project` } } },
    });
    return r.body.result.structuredContent.decision_id as string;
  };
  const activeDecisionId = await propose(`${name}: use pnpm`);
  const proposedDecisionId = await propose(`${name}: target Node 22`);
  const approved = await h.call('POST', `/api/v1/me/decisions/${activeDecisionId}/approve`, { as: { user }, body: {} });
  if (approved.status !== 200) throw new Error(`approve ${approved.status} ${approved.text}`);

  const signed = await h.sign(phone, { pcId: pc.pcId, sessionId: stopSession.session_id, waitEventId: stopWait.wait_event_id });
  const sent = await h.call('POST', '/api/v1/me/replies', { as: { user }, body: signed });
  if (sent.status !== 201) throw new Error(`reply ${sent.status} ${sent.text}`);

  const tokens = await h.call('GET', '/api/v1/me/tokens', { as: { user } });
  const mcpTokenId = tokens.body.tokens.find((t: { scope: string }) => t.scope === 'mcp').token_id as string;

  return {
    user,
    pc,
    phone,
    mcp,
    stopSession,
    permSession,
    stopWait,
    permWait,
    ruleId: rule.body.rule.rule_id,
    activeDecisionId,
    proposedDecisionId,
    replyId: signed.envelope.reply_id,
    mcpTokenId,
  };
}

/** Everything one user owns, as the admin login sees it: used to prove an attack changed nothing. */
export async function snapshotOwner(h: Harness, owner: string): Promise<string> {
  const tables = [
    'devices',
    'api_tokens',
    'projects',
    'sessions',
    'waits',
    'pending_replies',
    'decisions',
    'decision_events',
    'standing_rules',
    'parking_lot',
    'push_subscriptions',
    'conversation_requests',
    'conversation_pages', 'made_lists', 'file_requests', 'file_chunks',
    'start_requests', 'folder_lists', 'drop_requests', 'drop_chunks', 'pc_asks',
  ];
  const out: Record<string, unknown> = {};
  for (const t of tables) {
    out[t] = await h.sql(`select * from public.${t} where owner_id = $1 order by 1, 2, 3`, [owner]);
  }
  out['pairing_codes'] = await h.sql('select * from public.pairing_codes where owner_id = $1 order by id', [owner]);
  return JSON.stringify(out);
}
