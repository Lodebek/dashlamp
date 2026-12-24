/**
 * createApi: the whole HTTP API as one Fetch-API function, `handle(Request) -> Response`.
 * No framework, no Node-only types: the Next.js app mounts it from a catch-all route handler, and
 * src/dev-server.ts serves it from plain Node.
 *
 * THE RULE: the cloud relays, it never decides and never executes. There is no route, parameter
 * or stored field through which this server could cause anything to run on a PC. It relays signed
 * replies it cannot produce (the phone's key never leaves the phone) and data (rules, decision
 * events, phone public keys) that the PC treats as data.
 */
import type { AuthProvider } from './auth/types.js';
import { makeLimiters, resolveConfig, silentLogger, type Ctx, type Logger, type ServerConfig, type Services } from './context.js';
import { deleteStaleBrowserTabs, deleteStaleAsks, deleteStaleConversations, deleteStaleDrops, deleteStaleFiles, deleteStalePairings, deleteStaleStarts, deleteStaleLockNonces, purgeOldClosedWaits, wipeExpiredReplies } from './data/maintenance.js';
import type { Db } from './db/types.js';
import { ApiFailure, internalError } from './http/errors.js';
import { errorResponse } from './http/respond.js';
import { Router } from './http/router.js';
import { health, healthDb, sweep } from './routes/health.js';
import { mcpEndpoint } from './routes/mcp.js';
import { meConversationAsk, meConversationRead } from './routes/me-conversation.js';
import { meFileAsk, meFileChunk, meFileStatus } from './routes/me-files.js';
import { pcFileChunk, pcMadeList } from './routes/pc-files.js';
import { meAskGet, meAskPost } from './routes/me-asks.js';
import { meFolders, meStartGet, meStartPost, meStartWithdraw } from './routes/me-starts.js';
import { pcFolders } from './routes/pc-folders.js';
import { meDropChunk, meDropGet, meDropPost, meDropWithdraw } from './routes/me-drops.js';
import { pcDropChunk, pcDropDone, pcDropGet, pcKeys } from './routes/pc-drops.js';
import { meDeviceRegister, meDeviceRename, meDeviceRevoke, meReadingKeyPut, meTokenCreate, meTokenRevoke, meTokensList } from './routes/me-devices.js';
import { meNotifications, meNotificationsSubscribe, meNotificationsTest, meNotificationsUnsubscribe, meNotifyPrefs, meNotifyPrefsPut } from './routes/me-notifications.js';
import { meBrowserTabs } from './routes/me-browser-tabs.js';
import { meMarkAllRead, meSessionMark } from './routes/me-marks.js';
import { meQueue, meReplyGet, meReplyPost } from './routes/me-queue.js';
import { preparePush } from './push/notify.js';
import {
  meDecisionAction,
  meDecisionsList,
  meRuleCreate,
  meRuleDelete,
  meRulesList,
  meRuleUpdate,
} from './routes/me-rules.js';
import { pairApprove, pairClaim, pairStart } from './routes/pairing.js';
import { pcConversationUpload, pcReplies, pcSync, pcStarts } from './routes/pc.js';
import { markGet } from './routes/mark.js';
import { meLooking } from './routes/me-looking.js';
import { meLockChallenge, meLockConfirm, meLockGet, meLockIdle, meLockLock, meLockOff, meLockOn, meLockReset, meLockUnlock, meLockUse } from './routes/me-lock.js';
import { readMark } from './data/marks.js';
import { clientMark, ownerFromMarkKey } from './mark-key.js';

export type Handler = (ctx: Ctx) => Promise<Response>;

export interface ApiDeps {
  db: Db;
  auth: AuthProvider;
  config: ServerConfig;
  /** Milliseconds, like Date.now. Tests move time with it. */
  clock?: () => number;
  log?: Logger;
  /**
   * Called when the cached copy of an account's change counter is behind the database: a client
   * said what it last read from the cache and the database has more, or a request that may have
   * changed something came from a client that said nothing. The host drops its cached copy here.
   * Without it the server keeps no cache and GET /api/v1/mark/:key reads the database each time.
   */
  onMarkBehind?: (ownerId: string, mark: number) => void | Promise<void>;
}

export interface HandleOptions {
  /** The client's address as the host knows it (socket address, or the platform's forwarded header). Rate limiting only. */
  clientAddress?: string;
}

export interface Api {
  handle(request: Request, options?: HandleOptions): Promise<Response>;
  /** The account a change-counter key was issued for, or null. Never touches the database. */
  markOwner(key: string): Promise<string | null>;
  /** An account's change counter as the database has it. */
  readMark(ownerId: string): Promise<number>;
  /** The route table, for documentation and tests. */
  readonly routes: ReadonlyArray<{ method: string; pattern: string }>;
}

export function buildRouter(): Router<Handler> {
  return (
    new Router<Handler>()
      // No auth
      .add('GET', '/api/health', health)
      .add('GET', '/api/health/db', healthDb)
      .add('POST', '/api/v1/sweep', sweep)
      .add('POST', '/api/v1/pair/start', pairStart)
      .add('POST', '/api/v1/pair/claim', pairClaim)
      .add('GET', '/api/v1/mark/:key', markGet)
      // PC token
      .add('POST', '/api/v1/pc/sync', pcSync)
      .add('GET', '/api/v1/pc/replies', pcReplies)
      .add('POST', '/api/v1/pc/starts', pcStarts)
      .add('POST', '/api/v1/pc/conversation', pcConversationUpload)
      .add('POST', '/api/v1/pc/made-list', pcMadeList)
      .add('POST', '/api/v1/pc/file-chunk', pcFileChunk)
      .add('POST', '/api/v1/pc/folders', pcFolders)
      .add('POST', '/api/v1/pc/keys', pcKeys)
      .add('GET', '/api/v1/pc/drops/:id', pcDropGet)
      .add('GET', '/api/v1/pc/drops/:id/chunks/:file/:part', pcDropChunk)
      .add('POST', '/api/v1/pc/drops/:id/done', pcDropDone)
      // Signed-in person
      .add('GET', '/api/v1/me/queue', meQueue)
      // The fingerprint or face lock: the unlock exchange is all a locked device is answered.
      .add('GET', '/api/v1/me/lock', meLockGet)
      .add('POST', '/api/v1/me/lock', meLockOn)
      .add('POST', '/api/v1/me/lock/challenge', meLockChallenge)
      .add('POST', '/api/v1/me/lock/unlock', meLockUnlock)
      .add('POST', '/api/v1/me/lock/lock', meLockLock)
      .add('POST', '/api/v1/me/lock/use', meLockUse)
      .add('PUT', '/api/v1/me/lock/idle', meLockIdle)
      .add('POST', '/api/v1/me/lock/off', meLockOff)
      .add('POST', '/api/v1/me/lock/reset', meLockReset)
      .add('POST', '/api/v1/me/lock/confirm', meLockConfirm)
      .add('POST', '/api/v1/me/looking', meLooking)
      .add('POST', '/api/v1/me/browser-tabs', meBrowserTabs)
      .add('POST', '/api/v1/me/replies', meReplyPost)
      .add('GET', '/api/v1/me/replies/:id', meReplyGet)
      .add('POST', '/api/v1/me/devices', meDeviceRegister)
      .add('PATCH', '/api/v1/me/devices/:id', meDeviceRename)
      .add('DELETE', '/api/v1/me/devices/:id', meDeviceRevoke)
      .add('PUT', '/api/v1/me/devices/:device_id/reading-key', meReadingKeyPut)
      .add('POST', '/api/v1/me/pair/approve', pairApprove)
      .add('GET', '/api/v1/me/rules', meRulesList)
      .add('POST', '/api/v1/me/rules', meRuleCreate)
      .add('PATCH', '/api/v1/me/rules/:id', meRuleUpdate)
      .add('DELETE', '/api/v1/me/rules/:id', meRuleDelete)
      .add('GET', '/api/v1/me/decisions', meDecisionsList)
      .add('POST', '/api/v1/me/decisions/:id/approve', meDecisionAction('approve'))
      .add('POST', '/api/v1/me/decisions/:id/kill', meDecisionAction('kill'))
      .add('POST', '/api/v1/me/decisions/:id/supersede', meDecisionAction('supersede'))
      .add('GET', '/api/v1/me/tokens', meTokensList)
      .add('POST', '/api/v1/me/tokens', meTokenCreate)
      .add('DELETE', '/api/v1/me/tokens/:id', meTokenRevoke)
      .add('GET', '/api/v1/me/notifications', meNotifications)
      .add('POST', '/api/v1/me/notifications', meNotificationsSubscribe)
      .add('POST', '/api/v1/me/notifications/:id/test', meNotificationsTest)
      .add('DELETE', '/api/v1/me/notifications/:id', meNotificationsUnsubscribe)
      .add('GET', '/api/v1/me/notify-prefs/:device_id', meNotifyPrefs)
      .add('PUT', '/api/v1/me/notify-prefs/:device_id', meNotifyPrefsPut)
      .add('POST', '/api/v1/me/sessions/:session_id/mark', meSessionMark)
      .add('POST', '/api/v1/me/marks/read-all', meMarkAllRead)
      .add('POST', '/api/v1/me/sessions/:session_id/conversation', meConversationAsk)
      .add('GET', '/api/v1/me/sessions/:session_id/conversation', meConversationRead)
      .add('POST', '/api/v1/me/sessions/:session_id/files/:file_id', meFileAsk)
      .add('GET', '/api/v1/me/sessions/:session_id/files/:file_id', meFileStatus)
      .add('GET', '/api/v1/me/sessions/:session_id/files/:file_id/chunks/:part', meFileChunk)
      .add('GET', '/api/v1/me/folders', meFolders)
      .add('POST', '/api/v1/me/asks', meAskPost)
      .add('GET', '/api/v1/me/asks/:id', meAskGet)
      .add('POST', '/api/v1/me/starts', meStartPost)
      .add('GET', '/api/v1/me/starts/:id', meStartGet)
      .add('DELETE', '/api/v1/me/starts/:id', meStartWithdraw)
      .add('POST', '/api/v1/me/drops', meDropPost)
      .add('POST', '/api/v1/me/drops/:id/chunks', meDropChunk)
      .add('GET', '/api/v1/me/drops/:id', meDropGet)
      .add('DELETE', '/api/v1/me/drops/:id', meDropWithdraw)
      // MCP token
      .add('POST', '/api/mcp', mcpEndpoint)
  );
}

/**
 * What goes to the server log about an unexpected error: class, driver code and a capped message.
 * Never the query, its parameters, or a stack; and none of this ever reaches a client.
 */
function describe(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return { error: err.name, ...(typeof code === 'string' ? { code } : {}), detail: err.message.slice(0, 300) };
  }
  return { error: typeof err };
}

export function createApi(deps: ApiDeps): Api {
  const config = resolveConfig(deps.config);
  const clock = deps.clock ?? Date.now;
  const log = deps.log ?? silentLogger;
  const push = preparePush(deps.config.push, () => Math.floor(clock() / 1000), log);
  const svc: Services = { db: deps.db, auth: deps.auth, config, clock, log, limits: makeLimiters(config, clock), trigram: null, ping: null, push };
  const router = buildRouter();
  let lastMaintenance = Number.NEGATIVE_INFINITY;

  /** Housekeeping on the side of ordinary requests (the host has no scheduled jobs). Never fails a request. */
  async function maybeMaintain(nowSec: number): Promise<void> {
    if (nowSec - lastMaintenance < config.maintenanceIntervalSeconds) return;
    lastMaintenance = nowSec;
    try {
      await wipeExpiredReplies(svc.db, nowSec);
      await purgeOldClosedWaits(svc.db, nowSec);
      await deleteStalePairings(svc.db, nowSec);
      await deleteStaleConversations(svc.db, nowSec);
      await deleteStaleFiles(svc.db, nowSec);
      await deleteStaleDrops(svc.db, nowSec);
      await deleteStaleStarts(svc.db, nowSec);
      await deleteStaleAsks(svc.db, nowSec);
      await deleteStaleLockNonces(svc.db, nowSec);
      await deleteStaleBrowserTabs(svc.db, nowSec);
    } catch (err) {
      log.warn('maintenance failed', describe(err));
    }
  }

  /**
   * Keeps the host's cached change counter honest. A client that reads the cached counter says
   * what it last read; if the database has more, the cache missed a change (whatever the reason)
   * and is dropped. A request that can change things, from a client that said nothing, always
   * drops it. Costs one primary-key read, on a database this request has already woken.
   */
  /**
   * The counter this process last told the host about, per account. A read can move the counter
   * too (asking a quiet PC to check in, a reply expiring), so "was this a write?" is not the
   * question; "has it moved since I last said so?" is. A new process knows nothing and so reports
   * each account once, which costs one cache refill while the database is awake anyway.
   */
  const told = new Map<string, number>();
  async function healMark(ownerId: string, request: Request): Promise<void> {
    if (!deps.onMarkBehind) return;
    const seen = clientMark(request);
    try {
      const mark = await readMark(ownerId, svc.db);
      const moved = mark > (told.get(ownerId) ?? -1);
      // A client that names a lower number is looking at a cached copy that missed a change,
      // whoever was supposed to announce it: say it again.
      if (!moved && !(seen !== null && seen < mark)) return;
      if (told.size > 20_000) told.clear();
      told.set(ownerId, mark);
      await deps.onMarkBehind(ownerId, mark);
    } catch (err) {
      log.warn('change counter check failed', describe(err));
    }
  }

  async function handle(request: Request, options: HandleOptions = {}): Promise<Response> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return errorResponse(new ApiFailure(400, 'bad_url', 'The request URL is not valid.'));
    }
    const match = router.match(request.method, url.pathname);
    if (match.kind === 'not_found') return errorResponse(new ApiFailure(404, 'not_found', 'There is no such endpoint.'));
    if (match.kind === 'method_not_allowed') {
      return errorResponse(
        new ApiFailure(405, 'method_not_allowed', `This endpoint accepts ${match.allow.join(', ')}.`, { allow: match.allow.join(', ') }),
      );
    }
    const ctx: Ctx = {
      request,
      url,
      params: match.params,
      clientAddress: options.clientAddress?.slice(0, 100) || 'unknown',
      svc,
      now: () => Math.floor(clock() / 1000),
      owner: null,
    };
    try {
      const response = await match.route.handler(ctx);
      // Housekeeping rides only on successful requests, so junk and forged tokens never cause a
      // query, and never on the health or keep-alive routes (at most one query each).
      const quiet =
        match.route.pattern.startsWith('/api/health') || match.route.pattern.startsWith('/api/v1/mark/') || match.route.pattern === '/api/v1/sweep';
      if (response.status < 400 && !quiet) await maybeMaintain(ctx.now());
      if (response.status < 400 && ctx.owner !== null) await healMark(ctx.owner, request);
      return response;
    } catch (err) {
      if (err instanceof ApiFailure) return errorResponse(err);
      log.error('unhandled error', { route: `${request.method} ${match.route.pattern}`, ...describe(err) });
      return errorResponse(internalError());
    }
  }

  return {
    handle,
    markOwner: (key) => ownerFromMarkKey(key, config.tokenPepper),
    readMark: (ownerId) => readMark(ownerId, svc.db),
    routes: router.list().map((r) => ({ method: r.method, pattern: r.pattern })),
  };
}
