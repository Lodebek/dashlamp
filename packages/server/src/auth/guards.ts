/**
 * The two ways a request proves who it is.
 *
 * Signed-in person: the AuthProvider (platform sign-in, or the dev stand-in) names the user.
 *
 * Token (PC companion, MCP client), in this order (security invariant 6):
 *   1. If this address already sent too many bad tokens, refuse without reading the token.
 *   2. Parse `Authorization: Bearer <token>`.
 *   3. core checkToken: format and HMAC with TOKEN_PEPPER. No database, no network. Junk and
 *      forgeries stop here (test/token-precheck.test.ts proves zero database queries).
 *   4. Scope check, still without the database: a token of the wrong kind gets 403.
 *   5. Only now look up sha256(token), and confirm key id, scope, revocation, expiry and device.
 * Every later query takes ownerId from the row found in step 5, never from the request
 * (security invariant 5).
 */
import { checkToken, hashToken, type TokenScope } from '@dashlamp/core';
import type { Ctx } from '../context.js';
import { findTokenByHash } from '../data/preauth.js';
import { touchToken } from '../data/devices.js';
import { browserLockFor, isLocked, deviceLocked } from '../lock.js';
import { forbidden, notSignedIn, signInAgain, tooManyRequests, unauthorized } from '../http/errors.js';
import type { SessionUser } from './types.js';

export interface TokenPrincipal {
  ownerId: string;
  tokenId: string;
  scope: TokenScope;
  /** The PC this token belongs to (pc scope only). */
  deviceId: string | null;
}

const BEARER = /^Bearer ([\x21-\x7e]{1,256})$/;
const WWW_AUTH = { 'www-authenticate': 'Bearer' };

export async function requireToken(ctx: Ctx, allowed: readonly TokenScope[]): Promise<TokenPrincipal> {
  const { svc } = ctx;
  const limiter = svc.limits.badToken;
  const wait = limiter.blocked(ctx.clientAddress);
  if (wait) throw tooManyRequests(wait);

  const header = ctx.request.headers.get('authorization');
  if (!header) throw unauthorized('missing_token', 'This endpoint needs a token: send Authorization: Bearer <token>.', WWW_AUTH);
  const m = BEARER.exec(header);
  const now = ctx.now();
  const parsed = m ? await checkToken(m[1], svc.config.tokenPepper, now) : null;
  if (!m || !parsed) {
    limiter.take(ctx.clientAddress);
    throw unauthorized('invalid_token', 'The token is not valid. Check that it was copied in full, or create a new one.', WWW_AUTH);
  }
  if (!allowed.includes(parsed.scope)) {
    throw forbidden('wrong_token_scope', `This endpoint does not accept ${parsed.scope} tokens.`);
  }

  const record = await findTokenByHash(svc.db, await hashToken(m[1]!));
  if (!record || record.key_id !== parsed.key_id || record.scope !== parsed.scope) {
    limiter.take(ctx.clientAddress);
    throw unauthorized('invalid_token', 'The token is not valid. Check that it was copied in full, or create a new one.', WWW_AUTH);
  }
  if (record.device_revoked) {
    throw forbidden('pc_revoked', 'This PC was removed from your account in the web app. Run the pair command on the PC to connect it again.');
  }
  if (record.revoked) throw unauthorized('token_revoked', 'This token was revoked. Create a new one in the web app.', WWW_AUTH);
  if (record.expires_at !== null && record.expires_at <= now) {
    throw unauthorized('token_expired', 'This token has expired.', WWW_AUTH);
  }
  await touchToken(record.owner_id, svc.db, record.token_id, now);
  ctx.owner = record.owner_id;
  return { ownerId: record.owner_id, tokenId: record.token_id, scope: record.scope, deviceId: record.device_id };
}

export interface UserOptions {
  /** Require a sign-in newer than ServerConfig.freshAuthSeconds. */
  fresh?: boolean;
  /**
   * Answered even while this browser's device lock is closed. Only the unlock exchange and what
   * sign-out needs: everything else a locked device asks is refused.
   */
  whileLocked?: boolean;
}

export async function requireUser(ctx: Ctx, options: UserOptions = {}): Promise<SessionUser> {
  let user: SessionUser | null = null;
  try {
    user = await ctx.svc.auth.getUser(ctx.request);
  } catch {
    user = null;
  }
  if (!user || typeof user.userId !== 'string' || user.userId.length === 0) throw notSignedIn();
  if (options.fresh) {
    const age = ctx.now() - (Number.isFinite(user.authenticatedAt) ? user.authenticatedAt : 0);
    if (age > ctx.svc.config.freshAuthSeconds) throw signInAgain();
  }
  ctx.owner = user.userId;
  ctx.lock = await browserLockFor(ctx, user);
  if (!options.whileLocked && ctx.lock && isLocked(ctx.lock, ctx.now())) throw deviceLocked();
  return user;
}
