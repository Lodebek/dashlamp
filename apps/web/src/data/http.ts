/**
 * The one way this app talks to the API. Same-origin `/api/v1/...` with the sign-in cookie
 * (in development next.config.ts proxies it to the API dev server).
 *
 * - Sends and receives JSON. Every failure becomes an ApiError carrying the server's errorCode
 *   and its message, which is written for a person and safe to show as text.
 * - 401 means nobody is signed in: the app switches to its sign-in state.
 * - 403 fresh_sign_in_required: the app offers to sign in again.
 * - Nothing is logged here, least of all request bodies (they can hold replies).
 */
import { MARK_HEADER, seenMark } from '@/lib/change-signal';
import { lockSnapshot, setLocked } from '@/lib/lock-state';
import { giveUpAfter } from '@/lib/read-order';
import { PAGE_OUT_OF_DATE, PAGE_VERSION, PAGE_VERSION_HEADER } from '@/lib/page-version';
import { markFreshNeeded, markSignedIn, markSignedOut } from './session';

export class ApiError extends Error {
  constructor(
    public readonly errorCode: string,
    message: string,
    /** HTTP status, or 0 when the server could not be reached. */
    public readonly status = 0,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const API_BASE = '/api/v1';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The body as the server expects it from us: { "$b64": "<base64url of the JSON>" }. A reply can hold
 * anything a person types about code ("../../", a URL with an IP address, a script tag), and the
 * hosting firewall answers 403 to those before the server sees the request. The server unwraps it
 * and applies its usual checks (packages/server http/body.ts).
 */
export function wrapBody(body: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return JSON.stringify({ $b64: btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') });
}

/** The deployment that answered our first call. A different one later means the site was updated. */
let firstBuild: string | null = null;

/** True when `got` shows a newer deployment than the one this page started with. */
export function isNewBuild(first: string | null, got: string | null): boolean {
  return !!first && !!got && first !== got;
}

/**
 * A tab can stay open for days. After the site is updated, its old code would keep talking to the
 * new server, and what it shows can then be wrong (it happened in the first trial: the page still
 * said "answer at your desk" after that rule was gone). So when an answer comes from a newer
 * deployment, load the new version. Not while something is typed and unsent: the next answer
 * tries again.
 */
function noteBuild(res: Response): void {
  const got = res.headers.get('x-dashlamp-build');
  if (!got) return;
  if (firstBuild === null) {
    firstBuild = got;
    return;
  }
  if (isNewBuild(firstBuild, got)) reloadUnlessTyping();
}

const RELOADED_AT = 'dashlamp-reloaded-at';

function reloadUnlessTyping(): void {
  if (typeof window === 'undefined') return;
  const typing = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea, input')).some(
    (el) => !['radio', 'checkbox', 'hidden', 'button', 'submit'].includes(el.type) && el.value.trim() !== '',
  );
  if (typing) return;
  // At most once a minute, so a browser that somehow keeps getting an old page cannot spin.
  try {
    const last = Number(window.sessionStorage.getItem(RELOADED_AT) ?? 0);
    if (Date.now() - last < 60_000) return;
    window.sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  } catch {
    // No storage (private mode): reload anyway.
  }
  window.location.reload();
}

/** How long a read may take before the page stops waiting for it. */
const READ_TIMEOUT_MS = 20_000;

/**
 * Calls `${API_BASE}${path}`. `body` is sent as JSON when given (the server requires the JSON
 * content type on every body, even an empty one). Resolves with the parsed success body.
 */
export async function apiFetch<T>(method: Method, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  // A locked app asks for nothing but the unlock, and what sign-out needs. The server says the same.
  if (lockSnapshot().status === 'locked' && !path.startsWith('/me/lock') && !(method === 'DELETE' && path.startsWith('/me/notifications/'))) {
    throw new ApiError('device_locked', 'DashLamp is locked on this device. Unlock it first.', 423);
  }
  let res: Response;
  // The last cached change counter this page read, so the server can tell its cache is behind.
  const seen = seenMark();
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        accept: 'application/json',
        [PAGE_VERSION_HEADER]: String(PAGE_VERSION),
        ...(seen === null ? {} : { [MARK_HEADER]: String(seen) }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : wrapBody(body),
      // Reads give up after a while and are simply asked again. Sends are left to finish: giving
      // up on one would not stop it arriving, and the person would be told it had failed.
      ...(method === 'GET' ? { signal: giveUpAfter(READ_TIMEOUT_MS) } : {}),
    });
  } catch {
    throw new ApiError('network_error', 'Could not reach the server. Check your connection and try again.', 0);
  }

  noteBuild(res);

  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  const errorCode = isRecord(parsed) && typeof parsed.errorCode === 'string' ? parsed.errorCode : null;
  const message = isRecord(parsed) && typeof parsed.message === 'string' ? parsed.message : null;

  if (errorCode === 'device_locked') setLocked();
  if (res.status === 401) {
    markSignedOut();
    throw new ApiError(errorCode ?? 'not_signed_in', message ?? 'Please sign in.', 401);
  }
  if (!res.ok || !isRecord(parsed) || parsed.ok !== true) {
    if (errorCode === 'fresh_sign_in_required') markFreshNeeded();
    // The server says this page's code is too old for it: load the current page.
    if (errorCode === PAGE_OUT_OF_DATE) reloadUnlessTyping();
    throw new ApiError(
      errorCode ?? 'bad_response',
      message ?? `The server sent an unexpected answer (${res.status}). Please try again.`,
      res.status,
    );
  }
  markSignedIn();
  return parsed as T;
}
