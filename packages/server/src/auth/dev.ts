/**
 * Development sign-in: a signed value naming a test user and when they "signed in", carried in a
 * cookie (browser) or a header (scripts and tests). Signed with HMAC-SHA256 so a value cannot be
 * edited to name somebody else. It refuses to construct when NODE_ENV is "production" unless the
 * caller sets allowInProduction explicitly.
 */
import { base64url } from '@dashlamp/core';
import type { AuthProvider, SessionUser } from './types.js';

export const DEV_SESSION_COOKIE = 'dashlamp_dev_session';
export const DEV_SESSION_HEADER = 'x-dashlamp-dev-session';

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface DevAuthOptions {
  /** HMAC key. Defaults to random bytes, so sessions end when the process restarts. */
  secret?: string;
  /** Sessions older than this are refused (seconds, default 7 days). */
  maxAgeSeconds?: number;
  /** Milliseconds, like Date.now. */
  clock?: () => number;
  /** Escape hatch for a deliberate production demo. Never set this for real users. */
  allowInProduction?: boolean;
}

export interface DevAuth extends AuthProvider {
  /** A signed session value for `userId`, signed in at `authenticatedAt` (unix seconds, default now). */
  sessionValue(userId: string, authenticatedAt?: number): Promise<string>;
  /** Request headers that sign in as `userId`. */
  headersFor(userId: string, authenticatedAt?: number): Promise<Record<string, string>>;
  /** A Set-Cookie value for the dev server's sign-in page. */
  setCookie(userId: string, authenticatedAt?: number): Promise<string>;
}

const b64url = (bytes: Uint8Array): string => base64url.encode(bytes);

function fromB64url(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    return base64url.decode(s);
  } catch {
    return null;
  }
}

function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

export function createDevAuth(options: DevAuthOptions = {}): DevAuth {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  if (env.NODE_ENV === 'production' && options.allowInProduction !== true) {
    throw new Error('Development sign-in is disabled when NODE_ENV is "production". Use the hosted sign-in provider.');
  }
  const clock = options.clock ?? Date.now;
  const maxAge = options.maxAgeSeconds ?? 7 * 24 * 3600;
  const secretBytes = options.secret !== undefined ? new TextEncoder().encode(options.secret) : crypto.getRandomValues(new Uint8Array(32));
  if (secretBytes.byteLength < 16) throw new Error('Development sign-in secret must be at least 16 bytes.');
  const keyPromise = crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const enc = new TextEncoder();

  async function sessionValue(userId: string, authenticatedAt?: number): Promise<string> {
    if (!USER_ID.test(userId)) throw new Error('Dev user ids are 1-64 letters, digits, "_" or "-".');
    const at = authenticatedAt ?? Math.floor(clock() / 1000);
    const body = `v1.${b64url(enc.encode(userId))}.${at}`;
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await keyPromise, enc.encode(body)));
    return `${body}.${b64url(mac)}`;
  }

  async function parse(value: string): Promise<SessionUser | null> {
    if (value.length > 300) return null;
    const parts = value.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;
    const [, userPart, atPart, macPart] = parts as [string, string, string, string];
    if (!/^\d{1,12}$/.test(atPart)) return null;
    const mac = fromB64url(macPart);
    if (!mac || mac.byteLength !== 32) return null;
    const valid = await crypto.subtle.verify('HMAC', await keyPromise, mac, enc.encode(`v1.${userPart}.${atPart}`));
    if (!valid) return null;
    const userBytes = fromB64url(userPart);
    if (!userBytes) return null;
    const userId = new TextDecoder().decode(userBytes);
    if (!USER_ID.test(userId)) return null;
    const authenticatedAt = Number(atPart);
    const now = Math.floor(clock() / 1000);
    if (authenticatedAt > now + 60 || now - authenticatedAt > maxAge) return null;
    return { userId, authenticatedAt, sessionId: macPart };
  }

  return {
    async getUser(request: Request): Promise<SessionUser | null> {
      const value = request.headers.get(DEV_SESSION_HEADER) ?? readCookie(request.headers.get('cookie'), DEV_SESSION_COOKIE);
      if (!value) return null;
      try {
        return await parse(value);
      } catch {
        return null;
      }
    },
    sessionValue,
    async headersFor(userId, authenticatedAt) {
      return { [DEV_SESSION_HEADER]: await sessionValue(userId, authenticatedAt) };
    },
    async setCookie(userId, authenticatedAt) {
      return `${DEV_SESSION_COOKIE}=${await sessionValue(userId, authenticatedAt)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
    },
  };
}
