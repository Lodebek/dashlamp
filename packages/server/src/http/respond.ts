import type { ApiFailure } from './errors.js';

/**
 * Headers on every API response. Nothing the API returns is cacheable by a shared cache: on the
 * hosted platform cookies are not part of the edge cache key, so a response without `private` could
 * be served to another visitor (platform notes, section 8).
 */
export const API_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'private, no-store, max-age=0',
  vary: 'Authorization, Cookie',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export function jsonResponse(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...API_HEADERS, ...extraHeaders } });
}

export function emptyResponse(status: number, extraHeaders: Record<string, string> = {}): Response {
  const headers: Record<string, string> = { ...API_HEADERS, ...extraHeaders };
  delete headers['content-type'];
  return new Response(null, { status, headers });
}

export function ok<T extends object>(body: T, status = 200): Response {
  return jsonResponse(status, { ok: true, ...body });
}

export function errorResponse(failure: ApiFailure): Response {
  return jsonResponse(failure.status, { ok: false, errorCode: failure.errorCode, message: failure.message }, failure.headers);
}
