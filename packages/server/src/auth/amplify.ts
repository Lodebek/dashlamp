/**
 * Hosted sign-in: maps the platform's session (AWS Amplify Gen 3) to the SessionUser the API uses.
 * Nothing here imports the platform's packages, so this package builds and tests without them: the
 * Next.js app creates the platform objects and passes them in (apps/web/src/server/hosted-api.ts).
 *
 *   import { cookies } from 'next/headers'
 *   import { createServerAuth } from '@aws-amplifygen3/auth-js/server'
 *
 *   const auth = createAmplifyAuth({
 *     serverAuthFor: async () => createServerAuth({
 *       baseUrl: `${backendUrl}/auth`,
 *       publishableKey,                 // required, else it throws
 *       cookies: await cookies(),
 *     }),
 *     sessionStartedAt,                 // see below
 *   })
 *
 * What the platform returns (read from the SDK's own type definitions, @aws-amplifygen3/auth-js 1.0.0):
 *   getSession() -> { data: { session: Session | null }, error }
 *   Session      -> { access_token: <JWT>, user: { id, email?, ... }, ... }
 *   JWT claims   -> sub, sid, iat, exp (seen on the live service, December 2026). The SDK types name
 *                   `session_id` and an optional amr: [{ method, timestamp }]; both spellings are read.
 *
 * Facts that shape the mapping:
 *   - The browser client must be created with `auth: { sessionStore: 'cookie' }`, or server code sees
 *     no user on a deployed app.
 *   - getSession() sends the request's session cookie to the platform and gets a token back, so the
 *     token below is the platform's own answer over TLS, never something the browser handed us. That
 *     is why its claims are read without checking the signature again.
 *   - The user id is text; its shape is not documented, so it is never parsed.
 *
 * When did this person last prove who they are? The platform's own "recent sign-in" setting only
 * guards its built-in actions, so the API checks recency itself and needs a time. Two sources, in
 * order:
 *   1. The token's `amr` claim, when it carries timestamps (the newest one).
 *   2. `sessionStartedAt(userId, sessionId)`: the hosting app looks up when the session named by the
 *      token's session id claim was created (a platform session is created by a sign-in and only extended
 *      afterwards). Answers are remembered per session id; a session's start never changes.
 * With neither, authenticatedAt is 0 and every "recent sign-in" route refuses: fail closed.
 */
import type { AuthProvider, SessionUser } from './types.js';

/** The one method this module calls on the platform's server auth object. */
export interface AmplifyServerAuthLike {
  getSession(): Promise<{ data?: unknown; error?: unknown } | null | undefined>;
}

export interface AmplifyAuthOptions {
  /** Builds the platform's server auth for this request (see the example at the top of the file). */
  serverAuthFor(request: Request): Promise<AmplifyServerAuthLike>;
  /**
   * When the session with this id was created, in unix seconds, or null when it cannot be found.
   * Must only answer for a session that belongs to `userId`. May throw; a throw counts as null.
   */
  sessionStartedAt?(userId: string, sessionId: string): Promise<number | null>;
  /** A label the account's owner recognises, such as its email address (see AuthProvider.describeUser). */
  describeUser?(userId: string): Promise<string | null>;
  /** Optional logger for shape mismatches, so a wrong assumption shows up in logs rather than silently. */
  onShapeMismatch?: (what: string) => void;
}

/** Most session start times remembered at once. Oldest entries are dropped first. */
const START_CACHE_MAX = 500;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The claims of a JWT, unverified (see the note at the top of the file), or null if it is not one. */
function readClaims(token: unknown): Record<string, unknown> | null {
  if (typeof token !== 'string' || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The newest timestamp in an `amr` claim written as [{ method, timestamp }], or 0. */
function newestAmrTime(amr: unknown): number {
  if (!Array.isArray(amr)) return 0;
  let newest = 0;
  for (const entry of amr) {
    const t = isRecord(entry) ? entry.timestamp : undefined;
    if (typeof t === 'number' && Number.isFinite(t) && t > newest) newest = Math.floor(t);
  }
  return newest;
}

export function createAmplifyAuth(options: AmplifyAuthOptions): AuthProvider {
  const startCache = new Map<string, number>();

  async function startOf(userId: string, sessionId: string): Promise<number> {
    const key = `${userId}\n${sessionId}`;
    const known = startCache.get(key);
    if (known !== undefined) return known;
    if (!options.sessionStartedAt) return 0;
    let found: number | null = null;
    try {
      found = await options.sessionStartedAt(userId, sessionId);
    } catch {
      found = null;
    }
    if (typeof found !== 'number' || !Number.isFinite(found) || found <= 0) return 0;
    const start = Math.floor(found);
    if (startCache.size >= START_CACHE_MAX) {
      const oldest = startCache.keys().next();
      if (!oldest.done) startCache.delete(oldest.value);
    }
    startCache.set(key, start);
    return start;
  }

  const provider: AuthProvider = {
    async getUser(request: Request): Promise<SessionUser | null> {
      let result: Awaited<ReturnType<AmplifyServerAuthLike['getSession']>>;
      try {
        result = await (await options.serverAuthFor(request)).getSession();
      } catch {
        return null;
      }
      const data = isRecord(result) ? result.data : null;
      if (!isRecord(data)) return null;
      const session = data.session;
      if (session === null || session === undefined) return null; // signed out: the ordinary case
      if (!isRecord(session)) {
        options.onShapeMismatch?.('getSession().data.session is not an object');
        return null;
      }
      const user = session.user;
      const userId = isRecord(user) ? user.id : undefined;
      if (typeof userId !== 'string' || userId.length === 0 || userId.length > 200) {
        options.onShapeMismatch?.('getSession().data.session.user.id missing or not text');
        return null;
      }

      const claims = readClaims(session.access_token);
      if (!claims) {
        options.onShapeMismatch?.('session.access_token is not a readable token; recent-sign-in routes will refuse');
        return { userId, authenticatedAt: 0 };
      }
      // The token and the user record must name the same person. If they ever disagree, trust neither.
      if (typeof claims.sub === 'string' && claims.sub !== userId) {
        options.onShapeMismatch?.('token subject and session user differ');
        return null;
      }

      // The live service calls the claim `sid`; the SDK's types call it `session_id`. Read either.
      const rawSession = typeof claims.session_id === 'string' ? claims.session_id : claims.sid;
      const named = typeof rawSession === 'string' && rawSession.length > 0 && rawSession.length <= 200 ? { sessionId: rawSession } : {};
      let authenticatedAt = newestAmrTime(claims.amr);
      let why = Array.isArray(claims.amr) ? 'amr has no timestamps' : 'no amr claim';
      if (authenticatedAt === 0) {
        // The live service calls the claim `sid`; the SDK's types call it `session_id`. Read either.
        const sessionId = typeof claims.session_id === 'string' ? claims.session_id : claims.sid;
        if (typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 200) {
          authenticatedAt = await startOf(userId, sessionId);
          why += options.sessionStartedAt ? '; the session lookup found nothing' : '; no session lookup configured';
        } else {
          why += '; no sid or session_id claim';
        }
      }
      if (authenticatedAt === 0) {
        // Claim names only, never values: enough to see what the platform sends without logging a token.
        options.onShapeMismatch?.(`no sign-in time found (${why}; claims: ${Object.keys(claims).sort().join(',')}); recent-sign-in routes will refuse`);
      }
      return { userId, authenticatedAt, ...named };
    },
  };

  if (options.describeUser) {
    const describe = options.describeUser;
    provider.describeUser = async (userId: string): Promise<string | null> => {
      try {
        const label = await describe(userId);
        return typeof label === 'string' && label.length > 0 ? label.slice(0, 200) : null;
      } catch {
        return null;
      }
    };
  }
  return provider;
}
