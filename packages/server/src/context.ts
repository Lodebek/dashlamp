import type { AuthProvider } from './auth/types.js';
import type { Db } from './db/types.js';
import type { Params } from './http/router.js';
import { RateLimiter, type RateLimitRule } from './http/rate-limit.js';
import type { PushSender } from './push/webpush.js';

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

export interface ServerConfig {
  /** TOKEN_PEPPER: the server secret behind every token MAC and the pairing-code key. 32+ characters. */
  tokenPepper: string;
  /** Routes that grant access or change what agents are told need a sign-in at most this old. Default 600. */
  freshAuthSeconds?: number;
  /** Largest accepted request body. Default 256 KiB (the hosted platform's own cap is 6 MB). */
  maxBodyBytes?: number;
  /** How long a relayed reply waits for its PC before it is wiped. Default 900 (15 minutes). */
  replyQueueSeconds?: number;
  /** How long a pairing code can be approved. Default 600. */
  pairingCodeSeconds?: number;
  /** How long after approval the PC may collect its token. Default 600. */
  pairingClaimSeconds?: number;
  /** A WORKING session on a PC silent for this long is shown as UNRESPONSIVE. Default 600. */
  unresponsiveAfterSeconds?: number;
  /** Housekeeping (wiping expired replies everywhere) runs at most this often. Default 300. */
  maintenanceIntervalSeconds?: number;
  /** Most MCP tokens one person may hold. Default 20. */
  maxMcpTokens?: number;
  /** Most PROPOSED decisions waiting at once (keeps an agent from flooding the queue). Default 50. */
  maxProposedDecisions?: number;
  /** Most parked ideas per person. Default 500. */
  maxParkedIdeas?: number;
  /** Force trigram search on or off; by default the server checks whether pg_trgm is installed. */
  trigram?: boolean;
  rateLimits?: Partial<Record<RateLimitName, RateLimitRule>>;
  /**
   * The unauthenticated health and keep-alive routes query the database at most once in this
   * long per server instance, however often they are called. Default 3600.
   */
  publicPingSeconds?: number;
  /**
   * Web Push notifications (src/push). Leave it out and notifications are simply unavailable: the
   * API says so, the web app offers no button, and nothing else changes.
   */
  push?: PushConfig;
}

export interface PushConfig {
  /** VAPID_PUBLIC_KEY: base64url of the 65-byte uncompressed P-256 public key. */
  vapidPublicKey: string;
  /** VAPID_PRIVATE_KEY: base64url of the 32-byte private key. A secret. */
  vapidPrivateKey: string;
  /** The site's own https origin, sent to push services as the VAPID subject (who is sending). */
  subject: string;
  /**
   * DEV SERVER ONLY, for local tests: one extra origin a push may go to, on this machine's
   * loopback address (http://127.0.0.1:<port>). Set from the dev server's command line and nowhere
   * else (test/architecture.test.ts); refused unless it is a loopback origin.
   */
  devExtraOrigin?: string;
  /** Longest wait for any push service, in milliseconds, for all of one request's pushes together. Default 3000. */
  timeoutMs?: number;
}

export type RateLimitName = 'pairStart' | 'pairClaim' | 'pairApprove' | 'badToken' | 'browserTabs' | 'healthDb' | 'sweep';

const DEFAULT_LIMITS: Record<RateLimitName, RateLimitRule> = {
  /** A PC asks to pair: 10 per 10 minutes per address. */
  pairStart: { limit: 10, windowSeconds: 600 },
  /** The PC polls every few seconds while it waits; 120 per 10 minutes per address. */
  pairClaim: { limit: 120, windowSeconds: 600 },
  /** Wrong codes typed by one signed-in person: 10 per 10 minutes. */
  pairApprove: { limit: 10, windowSeconds: 600 },
  /** Malformed, forged or unknown tokens: 20 per minute per address, then refused unread. */
  badToken: { limit: 20, windowSeconds: 60 },
  /** Chat-tab reports from one account's browsers: they are sent only when something changes. */
  browserTabs: { limit: 120, windowSeconds: 60 },
  /** The public "is the service up" check: 6 a minute per address. */
  healthDb: { limit: 6, windowSeconds: 60 },
  /** The keep-alive visit (a scheduled job every 6 hours): 6 an hour per address. */
  sweep: { limit: 6, windowSeconds: 3600 },
};

export type ResolvedConfig = Required<Omit<ServerConfig, 'trigram' | 'rateLimits' | 'push'>> & {
  trigram: boolean | undefined;
  rateLimits: Record<RateLimitName, RateLimitRule>;
};

export function resolveConfig(c: ServerConfig): ResolvedConfig {
  if (typeof c.tokenPepper !== 'string' || c.tokenPepper.length < 32) {
    throw new Error('ServerConfig.tokenPepper (TOKEN_PEPPER) must be at least 32 characters.');
  }
  return {
    tokenPepper: c.tokenPepper,
    freshAuthSeconds: c.freshAuthSeconds ?? 600,
    maxBodyBytes: c.maxBodyBytes ?? 256 * 1024,
    replyQueueSeconds: c.replyQueueSeconds ?? 900,
    pairingCodeSeconds: c.pairingCodeSeconds ?? 600,
    pairingClaimSeconds: c.pairingClaimSeconds ?? 600,
    unresponsiveAfterSeconds: c.unresponsiveAfterSeconds ?? 600,
    maintenanceIntervalSeconds: c.maintenanceIntervalSeconds ?? 300,
    maxMcpTokens: c.maxMcpTokens ?? 20,
    maxProposedDecisions: c.maxProposedDecisions ?? 50,
    maxParkedIdeas: c.maxParkedIdeas ?? 500,
    publicPingSeconds: c.publicPingSeconds ?? 3600,
    trigram: c.trigram,
    rateLimits: { ...DEFAULT_LIMITS, ...(c.rateLimits ?? {}) },
  };
}

export interface Services {
  db: Db;
  auth: AuthProvider;
  config: ResolvedConfig;
  /** Milliseconds, like Date.now. */
  clock: () => number;
  log: Logger;
  limits: Record<RateLimitName, RateLimiter>;
  /** Cached answer to "is pg_trgm installed?". */
  trigram: Promise<boolean> | null;
  /** The last successful public database ping by this instance (routes/health.ts), or null. */
  ping: { atMs: number; dbMs: number } | null;
  /** Web Push, or null when this server has no VAPID keys (notifications unavailable). */
  push: PushService | null;
}

export interface PushService {
  sender: PushSender;
  /** The dev server's loopback test origin, or null (always null on a hosted copy). */
  devOrigin: string | null;
  /** Shared deadline for all pushes made while answering one request. */
  timeoutMs: number;
}

export function makeLimiters(config: ResolvedConfig, clock: () => number): Record<RateLimitName, RateLimiter> {
  const out = {} as Record<RateLimitName, RateLimiter>;
  for (const name of Object.keys(config.rateLimits) as RateLimitName[]) {
    out[name] = new RateLimiter(config.rateLimits[name], clock);
  }
  return out;
}

export interface Ctx {
  request: Request;
  url: URL;
  params: Params;
  /** Best-known client address, for rate limiting only. */
  clientAddress: string;
  svc: Services;
  /** Unix seconds from the injected clock. */
  now(): number;
  /** The account this request acts for, set by the guards once the caller has proved who it is. */
  owner: string | null;
  /** The lock that is on for the browser asking, once requireUser has looked (null: none). */
  lock?: import('./data/locks.js').LockRow | null;
}
