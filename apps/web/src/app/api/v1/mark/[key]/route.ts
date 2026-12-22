/**
 * GET /api/v1/mark/<key>: an account's change counter, answered from this app's cache.
 *
 * Why this exists. The hosted database sleeps after five minutes without a request and is only
 * paid for while awake. A PC or an open page that asks it "anything new?" every few seconds keeps
 * it awake all month. They ask this route instead. The counter is kept in Next's data cache under
 * a tag of its own; the API drops that entry whenever the counter moves (see onMarkBehind in
 * src/server/hosted-api.ts). So a request here reaches the database only on the first look after
 * a change, when the database is awake anyway.
 *
 * It is more specific than the catch-all in ../../../[...path]/route.ts, so it shadows the API's
 * own uncached handler for the same address (packages/server/src/routes/mark.ts).
 *
 * No sign-in: the key is the whole permission, and all it permits is reading one number. A key
 * this server did not issue is refused before the cache or the database is touched.
 *
 * The response itself must never be kept by the edge or a browser: the caching is done here,
 * where it can be dropped on purpose.
 */
import { unstable_cache } from 'next/cache';
import { hostedApi, markTag, NotConfiguredError } from '@/server/hosted-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'private, no-store, max-age=0',
  'x-content-type-options': 'nosniff',
} as const;

const json = (status: number, body: unknown, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });

export async function GET(_request: Request, context: { params: Promise<{ key: string }> }): Promise<Response> {
  const { key } = await context.params;
  let api;
  try {
    api = await hostedApi();
  } catch (err) {
    if (!(err instanceof NotConfiguredError)) console.error(JSON.stringify({ level: 'error', message: 'api failed to start', error: err instanceof Error ? err.name : typeof err }));
    return json(503, { ok: false, errorCode: 'starting', message: 'The service is starting. Please try again in a moment.' }, { 'retry-after': '5' });
  }
  const owner = await api.markOwner(key);
  if (owner === null) return json(404, { ok: false, errorCode: 'no_such_counter', message: 'There is no such counter.' });
  const tag = markTag(owner);
  try {
    // Kept until the tag is dropped; never on a timer.
    const mark = await unstable_cache(() => api.readMark(owner), ['account-mark', tag], { tags: [tag], revalidate: false })();
    return json(200, { ok: true, mark });
  } catch (err) {
    console.error(JSON.stringify({ level: 'error', message: 'change counter read failed', error: err instanceof Error ? err.name : typeof err }));
    return json(503, { ok: false, errorCode: 'db_unavailable', message: 'The counter could not be read. Try again in a few seconds.' }, { 'retry-after': '5' });
  }
}
