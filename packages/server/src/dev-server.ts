/**
 * DEV ONLY: the API on a plain Node HTTP server, with an embedded PostgreSQL (PGlite) file database
 * and the development sign-in. The hosted app mounts createApi from a Next.js route instead.
 *
 *   npm run dev -w @dashlamp/server               # http://localhost:3211
 *   npm run dev -w @dashlamp/server -- --seed     # reset and fill the "demo" user first
 *
 * Options: --seed, --port <n>, --memory (throwaway in-memory database), --data <dir>.
 * Environment: PORT, TOKEN_PEPPER, DEV_AUTH_SECRET, DASHLAMP_DATA_DIR, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.
 *
 * Notifications (Web Push): with no VAPID keys in the environment, a throwaway pair is made at
 * start, so a browser subscribed during one run will not get pushes from the next.
 *   --no-push                     run without notifications (as a server with no keys would)
 *   --push-allow-origin <origin>  TESTS ONLY: also send pushes to this loopback origin, such as a
 *                                 stand-in push service at http://127.0.0.1:4123. A flag on
 *                                 purpose, not an environment variable, so it cannot leak into a
 *                                 hosted copy; and the API refuses anything but a loopback origin.
 *
 * Extra dev-only routes (not part of the API):
 *   GET /dev/sign-in?user=<id>[&next=<url on localhost:3210>]   sets the dev sign-in cookie
 *   GET /dev/sign-out                                           clears it
 *   GET /dev/whoami                                             who the cookie says you are
 *   GET /dev/stats                                              how many database calls and counter reads so far
 *
 * The change counter (GET /api/v1/mark/<key>) is answered here the way the hosted app answers it:
 * from a cache that is dropped when the API says the counter moved. So a test that watches
 * /dev/stats sees what the hosted database would see: nothing, while nothing changes.
 *
 * CORS is allowed for http://localhost:3210 (the web app in dev) only, with credentials.
 * It listens on 127.0.0.1 only.
 */
import { mkdirSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createApi } from './api.js';
import { createDevAuth, DEV_SESSION_COOKIE } from './auth/dev.js';
import type { Logger, PushConfig } from './context.js';
import { ensureDevUser } from './data/platform.js';
import { applyMigrations } from './db/migrate.js';
import { countingDb } from './db/pg-counting.js';
import { createPgliteDb } from './db/pglite.js';
import { seedDemo } from './dev-seed.js';
import { generateVapidKeys } from './push/webpush.js';

const WEB_ORIGIN = 'http://localhost:3210';
const DEV_PEPPER = 'dev-only-token-pepper-not-for-production-0123456789';
const DEV_AUTH_SECRET = 'dev-only-sign-in-secret-not-for-production';
const MAX_READ_BYTES = 1024 * 1024;
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const { values: args } = parseArgs({
  options: {
    seed: { type: 'boolean', default: false },
    port: { type: 'string' },
    memory: { type: 'boolean', default: false },
    data: { type: 'string' },
    'no-push': { type: 'boolean', default: false },
    'push-allow-origin': { type: 'string' },
    // TESTS ONLY: lets a test move this server's clock forward (GET /dev/clock?advance=SECONDS).
    'clock-control': { type: 'boolean', default: false },
  },
});

const port = Number(args.port ?? process.env.PORT ?? 3211);
const tokenPepper = process.env.TOKEN_PEPPER ?? DEV_PEPPER;
const dataDir = args.memory ? undefined : resolve(args.data ?? process.env.DASHLAMP_DATA_DIR ?? join(PACKAGE_ROOT, '.data', 'pglite'));

const log: Logger = {
  info: (m, f) => console.log(`[info] ${m}`, f ?? ''),
  warn: (m, f) => console.warn(`[warn] ${m}`, f ?? ''),
  error: (m, f) => console.error(`[error] ${m}`, f ?? ''),
};

function corsHeaders(origin: string | undefined): Record<string, string> {
  if (origin !== WEB_ORIGIN) return {};
  return { 'access-control-allow-origin': WEB_ORIGIN, 'access-control-allow-credentials': 'true' };
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string | Uint8Array | null): void {
  res.writeHead(status, headers);
  res.end(body ?? undefined);
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  send(res, status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }, JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Buffer | 'too_large'> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_READ_BYTES) return 'too_large';
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Notifications for the dev server: keys from the environment, else a throwaway pair. */
function devPushConfig(): { push?: PushConfig } {
  if (args['no-push']) {
    log.info('notifications: off (--no-push)');
    return {};
  }
  const fromEnv = process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY;
  const keys = fromEnv ? { publicKey: process.env.VAPID_PUBLIC_KEY!, privateKey: process.env.VAPID_PRIVATE_KEY! } : generateVapidKeys();
  const extra = args['push-allow-origin'];
  log.info(`notifications: on (${fromEnv ? 'keys from the environment' : 'throwaway keys for this run'})${extra ? `; also sending to ${extra}` : ''}`);
  return {
    push: {
      vapidPublicKey: keys.publicKey,
      vapidPrivateKey: keys.privateKey,
      // Push services want a way to reach whoever runs the server; a dev copy has no public site.
      subject: 'https://localhost',
      ...(extra ? { devExtraOrigin: extra } : {}),
    },
  };
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    console.error('The dev server does not run with NODE_ENV=production.');
    process.exit(1);
  }
  if (tokenPepper === DEV_PEPPER) log.warn('Using the built-in development TOKEN_PEPPER. Never use it for anything real.');
  if (dataDir) mkdirSync(dataDir, { recursive: true });

  const rawDb = await createPgliteDb(dataDir ? { dataDir } : {});
  const migrated = await applyMigrations(rawDb, { shim: true, log: (line) => log.info(line) });
  // Every call the API makes to the database is counted, for /dev/stats.
  const stats = { db_calls: 0, counter_reads: 0, counter_cache_fills: 0, counter_dropped: 0 };
  const db = countingDb(rawDb, () => {
    stats.db_calls++;
  });
  /** Stands in for the hosted app's cache of the change counter: one number per account. */
  const markCache = new Map<string, number>();
  log.info(`database ready (${dataDir ?? 'in memory'})`, { applied: migrated.applied.length, alreadyApplied: migrated.alreadyApplied.length });

  /** TESTS ONLY: how far --clock-control has moved this server's clock, in milliseconds. */
  let ahead = 0;
  const clock = () => Date.now() + ahead;
  const auth = createDevAuth({ secret: process.env.DEV_AUTH_SECRET ?? DEV_AUTH_SECRET, clock });
  const api = createApi({
    db,
    auth,
    clock,
    config: { tokenPepper, ...devPushConfig() },
    log,
    onMarkBehind(ownerId) {
      if (markCache.delete(ownerId)) stats.counter_dropped++;
    },
  });

  if (args.seed) {
    const seeded = await seedDemo(api, auth, db);
    console.log('\nSeeded user "demo": 1 PC, 6 sessions, 3 waits, 3 rules, 3 decisions (1 active), 1 parked idea.');
    console.log(`  PC token  (for the companion):  ${seeded.pcToken}`);
    console.log(`  MCP token (for an MCP client):  ${seeded.mcpToken}`);
    console.log('  No phone is registered: the web app registers its own key on first use.\n');
  }

  const server = createServer(async (req, res) => {
    const started = performance.now();
    const origin = req.headers.origin;
    const cors = corsHeaders(origin);
    const url = new URL(req.url ?? '/', `http://localhost:${port}`);
    try {
      if (req.method === 'OPTIONS') {
        if (!cors['access-control-allow-origin']) return send(res, 403, {}, null);
        return send(res, 204, {
          ...cors,
          'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'access-control-allow-headers': 'content-type, authorization, x-dashlamp-dev-session, x-dashlamp-check',
          'access-control-max-age': '600',
          vary: 'Origin',
        }, null);
      }

      if (url.pathname.startsWith('/dev/')) return await devRoute(req, res, url, cors);

      // The change counter, from the cache (see the note at the top of this file).
      if (req.method === 'GET' && url.pathname.startsWith('/api/v1/mark/')) {
        stats.counter_reads++;
        const owner = await api.markOwner(decodeURIComponent(url.pathname.slice('/api/v1/mark/'.length)));
        if (owner === null) return json(res, 404, { ok: false, errorCode: 'no_such_counter', message: 'There is no such counter.' }, cors);
        let mark = markCache.get(owner);
        if (mark === undefined) {
          mark = await api.readMark(owner);
          markCache.set(owner, mark);
          stats.counter_cache_fills++;
        }
        return json(res, 200, { ok: true, mark }, { ...cors, 'cache-control': 'private, no-store, max-age=0' });
      }

      const body = req.method === 'GET' || req.method === 'HEAD' ? null : await readBody(req);
      if (body === 'too_large') {
        return json(res, 413, { ok: false, errorCode: 'body_too_large', message: 'The request body is too large.' }, cors);
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      }
      const request = new Request(url, { method: req.method ?? 'GET', headers, ...(body && body.length ? { body: new Uint8Array(body) } : {}) });
      const response = await api.handle(request, { clientAddress: req.socket.remoteAddress ?? 'unknown' });
      const out: Record<string, string> = {};
      response.headers.forEach((v, k) => (out[k] = v));
      if (cors['access-control-allow-origin']) {
        Object.assign(out, cors);
        out['vary'] = out['vary'] ? `${out['vary']}, Origin` : 'Origin';
      }
      send(res, response.status, out, new Uint8Array(await response.arrayBuffer()));
    } catch (err) {
      log.error('dev server failure', { error: err instanceof Error ? err.message : String(err) });
      if (!res.headersSent) json(res, 500, { ok: false, errorCode: 'internal_error', message: 'Something went wrong on the server.' }, cors);
    } finally {
      log.info(`${req.method} ${url.pathname} ${res.statusCode} ${Math.round(performance.now() - started)}ms`);
    }
  });

  async function devRoute(req: IncomingMessage, res: ServerResponse, url: URL, cors: Record<string, string>): Promise<void> {
    if (req.method !== 'GET') return json(res, 405, { ok: false, errorCode: 'method_not_allowed', message: 'GET only.' }, cors);
    if (url.pathname === '/dev/sign-in') {
      const user = url.searchParams.get('user') ?? 'demo';
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(user)) return json(res, 400, { ok: false, errorCode: 'invalid_user', message: 'user is 1-64 letters, digits, "_" or "-".' }, cors);
      await ensureDevUser(rawDb, user);
      const cookie = await auth.setCookie(user);
      const next = url.searchParams.get('next');
      if (next && next.startsWith(`${WEB_ORIGIN}/`)) return send(res, 302, { location: next, 'set-cookie': cookie, 'cache-control': 'no-store' }, null);
      return json(res, 200, { ok: true, user, note: 'Signed in for development. The cookie is HttpOnly.' }, { ...cors, 'set-cookie': cookie });
    }
    if (url.pathname === '/dev/sign-out') {
      return json(res, 200, { ok: true }, { ...cors, 'set-cookie': `${DEV_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
    }
    if (url.pathname === '/dev/clock' && args['clock-control']) {
      ahead += Math.max(0, Math.floor(Number(url.searchParams.get('advance') ?? 0)) || 0) * 1000;
      return json(res, 200, { ok: true, ahead_seconds: ahead / 1000 }, cors);
    }
    if (url.pathname === '/dev/stats') return json(res, 200, { ok: true, ...stats }, cors);
    if (url.pathname === '/dev/whoami') {
      const headers = new Headers();
      if (req.headers.cookie) headers.set('cookie', req.headers.cookie);
      return json(res, 200, { ok: true, user: await auth.getUser(new Request(url, { headers })) }, cors);
    }
    return json(res, 404, { ok: false, errorCode: 'not_found', message: 'There is no such dev route.' }, cors);
  }

  server.listen(port, '127.0.0.1', () => {
    console.log(`DashLamp API (dev) on http://localhost:${port}`);
    console.log(`  sign in:  http://localhost:${port}/dev/sign-in?user=demo`);
    console.log(`  health:   http://localhost:${port}/api/health/db`);
  });

  const stop = async () => {
    server.close();
    await rawDb.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
