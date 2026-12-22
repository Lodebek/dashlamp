/**
 * Mounts the whole API (packages/server) under /api on the hosted app. One function per request:
 * Fetch Request in, Fetch Response out.
 *
 * In development this file is never reached: next.config.ts rewrites /api to the API dev server
 * before dynamic routes are matched.
 */
import { CLIENT_HEADER, fromOldPage, fromToolbarLight, PAGE_OUT_OF_DATE, PAGE_OUT_OF_DATE_MESSAGE, PAGE_VERSION_HEADER } from '@/lib/page-version';
import { hostedApi, NotConfiguredError } from '@/server/hosted-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'private, no-store, max-age=0',
  vary: 'Authorization, Cookie',
  'x-content-type-options': 'nosniff',
} as const;

/**
 * Which deployment answered. The web app remembers the first value it sees and reloads itself when
 * a later answer carries a different one, so a tab left open never keeps running an old version
 * against a new server (src/data/http.ts). Not a secret: the platform puts it in preview URLs.
 */
const BUILD = process.env.AMPLIFY_DEPLOYMENT_ID ?? '';
const BUILD_HEADER = 'x-dashlamp-build';

function stamped(res: Response): Response {
  if (!BUILD) return res;
  const headers = new Headers(res.headers);
  headers.set(BUILD_HEADER, BUILD);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function refuse(status: number, errorCode: string, message: string, extra: Record<string, string> = {}): Response {
  return stamped(new Response(JSON.stringify({ ok: false, errorCode, message }), { status, headers: { ...HEADERS, ...extra } }));
}

/**
 * The address the edge saw. Each proxy appends to X-Forwarded-For, so only the last entry was
 * written by infrastructure we trust; earlier entries are whatever the caller sent.
 * Used for rate limiting only.
 */
function clientAddress(request: Request): string | undefined {
  const forwarded = request.headers.get('x-forwarded-for');
  const last = forwarded?.split(',').pop()?.trim();
  return last || undefined;
}

async function handle(request: Request): Promise<Response> {
  // A browser says where a request came from. Another site may not drive this API with a visitor's
  // sign-in cookie. Programs (the PC companion, MCP clients) send no such header and use tokens.
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none' && request.method !== 'GET' && request.method !== 'HEAD') {
    return refuse(403, 'cross_site_request', 'This request came from another site and was refused.');
  }

  // An old copy of a page (left open, or shown again from the browser's own store) is told so in
  // words it will display, and the browser is told to drop the copies it kept of this site.
  // The toolbar light's read of the queue is the one exception (see fromToolbarLight).
  const pathname = new URL(request.url).pathname;
  if (!fromToolbarLight(request.method, pathname, request.headers.get(CLIENT_HEADER)) && fromOldPage(pathname, request.headers.get(PAGE_VERSION_HEADER))) {
    return refuse(409, PAGE_OUT_OF_DATE, PAGE_OUT_OF_DATE_MESSAGE, { 'clear-site-data': '"cache"' });
  }

  let api;
  try {
    api = await hostedApi();
  } catch (err) {
    if (err instanceof NotConfiguredError) {
      console.error(JSON.stringify({ level: 'error', message: 'api not configured', detail: err.message }));
      return refuse(503, 'not_configured', 'The service is not fully set up yet. Please try again later.', { 'retry-after': '60' });
    }
    console.error(JSON.stringify({ level: 'error', message: 'api failed to start', error: err instanceof Error ? err.name : typeof err }));
    return refuse(503, 'starting', 'The service is starting. Please try again in a moment.', { 'retry-after': '5' });
  }
  return stamped(await api.handle(request, { clientAddress: clientAddress(request) }));
}

export { handle as GET, handle as POST, handle as PATCH, handle as DELETE, handle as PUT };
