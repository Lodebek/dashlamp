/**
 * The API, hosted: one createApi per server instance, wired to the platform's database and sign-in
 * (AWS Amplify Gen 3). Server-only. Mounted by src/app/api/[...path]/route.ts.
 *
 * - Database: a standard `pg` pool from the platform's connector. It logs in as the admin role,
 *   which row-level security does not filter, so every query the API runs filters by owner itself
 *   (packages/server/src/data). No connection string exists anywhere: each new connection gets a
 *   short-lived token from the connector.
 * - Sign-in: the platform's server-side session reader, given this request's cookies.
 * - Secrets: TOKEN_PEPPER, set per environment with `aws amplifygen3 var set TOKEN_PEPPER --secret`.
 * - Notifications (optional): VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (the private one as a secret),
 *   made with `node scripts/make-vapid-keys.mjs <file>`. See pushConfig below.
 *
 * Environment variables are read with bracket access on purpose. next.config.ts inlines
 * `process.env.AMPLIFY_BACKEND_URL` for browser code at build time; bracket access is never
 * inlined, so server code always reads what the running deployment was given.
 */
import pg from 'pg';
import { revalidateTag } from 'next/cache';
import { cookies } from 'next/headers';
import { createDatabaseConnector } from '@aws-amplifygen3/db-js';
import { createServerAdmin, createServerAuth } from '@aws-amplifygen3/auth-js/server';
import { createAmplifyAuth, createApi, createPgPoolDb, type Api, type Logger, type PushConfig } from '@dashlamp/server';

/** Thrown when the deployment is missing something the API needs. The message names it, never its value. */
export class NotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotConfiguredError';
  }
}

/**
 * The cache tag of one account's change counter (src/app/api/v1/mark/[key]/route.ts). Account ids
 * are short; the encoding only keeps unusual characters out of the tag.
 */
export function markTag(ownerId: string): string {
  return `mark:${Buffer.from(ownerId, 'utf8').toString('base64url')}`.slice(0, 250);
}

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new NotConfiguredError(`${name} is not set for this deployment.`);
  return value;
}

/** One line of JSON per event, to the platform's log. Never request bodies, tokens or cookies. */
const log: Logger = {
  info: (message, fields) => console.log(JSON.stringify({ level: 'info', message, ...fields })),
  warn: (message, fields) => console.warn(JSON.stringify({ level: 'warn', message, ...fields })),
  error: (message, fields) => console.error(JSON.stringify({ level: 'error', message, ...fields })),
};

/**
 * Web Push settings, or none (notifications off, everything else unaffected). Both keys must be set
 * together. The VAPID subject, which tells a push service whose server is calling, is this site's
 * https origin: VAPID_SUBJECT if set, otherwise AMPLIFY_APP_URL (the platform sets that one for
 * production and custom environments, not for previews). A half-done setup is logged, by name only.
 */
function pushConfig(): { push?: PushConfig } {
  const vapidPublicKey = process.env['VAPID_PUBLIC_KEY'] ?? '';
  const vapidPrivateKey = process.env['VAPID_PRIVATE_KEY'] ?? '';
  if (!vapidPublicKey && !vapidPrivateKey) return {};
  let subject = process.env['VAPID_SUBJECT'] || process.env['AMPLIFY_APP_URL'] || '';
  if (subject && !subject.includes('://')) subject = `https://${subject}`;
  const missing = [
    ...(vapidPublicKey ? [] : ['VAPID_PUBLIC_KEY']),
    ...(vapidPrivateKey ? [] : ['VAPID_PRIVATE_KEY']),
    ...(subject ? [] : ['VAPID_SUBJECT']),
  ];
  if (missing.length > 0) {
    log.error('notifications are off: settings missing', { missing });
    return {};
  }
  // Invalid keys or a subject that is not https are refused (and logged) when the API starts.
  return { push: { vapidPublicKey, vapidPrivateKey, subject } };
}

function toUnixSeconds(value: unknown): number | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

async function build(): Promise<Api> {
  const backendUrl = need('AMPLIFY_BACKEND_URL');
  const publishableKey = need('AMPLIFY_BACKEND_PUBLISHABLE_KEY');
  const tokenPepper = need('TOKEN_PEPPER');
  const authUrl = `${backendUrl}/auth`;

  // The relay closes a connection an hour after it opened; retire ours well before that.
  const pool = new pg.Pool({ ...(await createDatabaseConnector().pgConfig()), max: 5, maxLifetimeSeconds: 45 * 60 });
  // An idle connection the database closed (it sleeps when unused) must not crash the process.
  pool.on('error', (err) => log.warn('idle database connection dropped', { error: err.name }));

  // Signed as this deployment's own role; no key exists for these calls.
  const admin = createServerAdmin({ baseUrl: authUrl });

  const auth = createAmplifyAuth({
    serverAuthFor: async () => {
      const jar = await cookies();
      return createServerAuth({
        baseUrl: authUrl,
        publishableKey,
        cookies: jar,
        // Reading a session can extend it or end it. Pass the change on to the browser, or a
        // person who uses the app every day is signed out when the first cookie runs out.
        setCookies(changed) {
          for (const c of changed) {
            try {
              jar.set(c.name, c.value, c.options);
            } catch {
              // The response has already started; the next request carries the change.
            }
          }
        },
      });
    },
    async sessionStartedAt(userId, sessionId) {
      let listed: Awaited<ReturnType<typeof admin.listUserSessions>>;
      try {
        listed = await admin.listUserSessions({ userId, limit: 100 });
      } catch (err) {
        log.warn('listing sessions threw', { error: err instanceof Error ? err.name : typeof err, detail: err instanceof Error ? err.message.slice(0, 200) : '' });
        return null;
      }
      const { data, error } = listed;
      if (error) {
        log.warn('could not list sessions for a sign-in time', { code: error.code ?? error.name });
        return null;
      }
      const match = data.sessions.find((s) => s.id === sessionId && s.userId === userId);
      if (!match) {
        // Shapes only, never values: enough to see why the token's session id matched nothing.
        log.warn('no session matches the token', {
          listed: data.sessions.length,
          claimLength: sessionId.length,
          idLengths: data.sessions.slice(0, 5).map((s) => String(s.id).length),
          matchesAToken: data.sessions.some((s) => s.token === sessionId),
        });
        return null;
      }
      return toUnixSeconds(match.createdAt);
    },
    async describeUser(userId) {
      const { data } = await admin.getUser({ id: userId });
      return data.user?.email ?? null;
    },
    onShapeMismatch: (what) => log.warn('sign-in answer not as expected', { what }),
  });

  return createApi({
    db: createPgPoolDb(pool),
    auth,
    config: { tokenPepper, ...pushConfig() },
    log,
    // The cached counter is behind the database: drop it, so the next look reads the database
    // (which this very request has just woken). { expire: 0 } means a stale copy is never served.
    onMarkBehind(ownerId) {
      revalidateTag(markTag(ownerId), { expire: 0 });
    },
  });
}

let api: Promise<Api> | undefined;

/** The API for this server instance. A failed start is not remembered: the next request tries again. */
export function hostedApi(): Promise<Api> {
  if (!api) {
    api = build().catch((err: unknown) => {
      api = undefined;
      throw err;
    });
  }
  return api;
}
