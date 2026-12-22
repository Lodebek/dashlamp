/**
 * GET /api/v1/mark/:key: an account's change counter, for whoever holds that account's key.
 *
 * No sign-in and no token: the key in the address is the whole permission, and all it permits is
 * reading one number. A key this server did not issue is refused before the database is touched.
 *
 * On the hosted app this route is shadowed by apps/web/src/app/api/v1/mark/[key]/route.ts, which
 * answers from the web app's cache so that polling it does not wake the database. This handler is
 * what the local dev server runs, and what the cached one is checked against.
 */
import type { Ctx } from '../context.js';
import { readMark } from '../data/marks.js';
import { notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { ownerFromMarkKey } from '../mark-key.js';

export async function markGet(ctx: Ctx): Promise<Response> {
  const owner = await ownerFromMarkKey(ctx.params['key'] ?? '', ctx.svc.config.tokenPepper);
  if (!owner) throw notFound('no_such_counter', 'There is no such counter.');
  return ok({ mark: await readMark(owner, ctx.svc.db) });
}
