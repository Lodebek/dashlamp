/**
 * POST /api/v1/me/looking: "a person is looking at the page right now".
 *
 * A signed-in page that is on screen, and that its person has touched in the last couple of
 * minutes, sends this every half minute or so. It only ever changes how often the account's PCs
 * look at the change counter (see data/marks.ts, `look`). It cannot make a PC do anything, and a
 * page in a background tab or left alone does not send it, so the database is free to sleep.
 */
import type { LookingResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { look } from '../data/marks.js';
import { ok } from '../http/respond.js';

export async function meLooking(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const now = ctx.now();
  const until = await look(user.userId, svc.db, now);
  const res: LookingResponse = { looking_until: until };
  return ok(res);
}
