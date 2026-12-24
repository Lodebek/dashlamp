import { PRODUCT } from '@dashlamp/core';
import type { HealthDbResponse, HealthResponse } from '../api-types.js';
import type { Ctx } from '../context.js';
import { pingDatabase } from '../data/platform.js';
import { ApiFailure, tooManyRequests } from '../http/errors.js';
import { ok } from '../http/respond.js';

/** GET /api/health: the process answers. Never touches the database. */
export async function health(ctx: Ctx): Promise<Response> {
  const body: HealthResponse = { service: PRODUCT.slug, time: ctx.now() };
  return ok(body);
}

/**
 * One trivial query, or the remembered result of one made within `publicPingSeconds`. Both routes
 * below need no sign-in, so this is what stops them being used to hold the database awake. Only a
 * success is remembered.
 */
async function ping(ctx: Ctx): Promise<{ dbMs: number; ageS: number }> {
  const { svc } = ctx;
  const last = svc.ping;
  const age = last ? svc.clock() - last.atMs : Number.POSITIVE_INFINITY;
  if (last && age < svc.config.publicPingSeconds * 1000) return { dbMs: last.dbMs, ageS: Math.max(0, Math.floor(age / 1000)) };
  const started = performance.now();
  try {
    await pingDatabase(svc.db);
  } catch {
    throw new ApiFailure(503, 'db_unavailable', 'The database did not answer. If it was asleep it may be waking up; try again in a few seconds.', {
      'retry-after': '5',
    });
  }
  const dbMs = Math.round((performance.now() - started) * 10) / 10;
  svc.ping = { atMs: svc.clock(), dbMs };
  return { dbMs, ageS: 0 };
}

/** GET /api/health/db: how long one trivial query took, and how long ago (the demo's live check). */
export async function healthDb(ctx: Ctx): Promise<Response> {
  const wait = ctx.svc.limits.healthDb.take(ctx.clientAddress);
  if (wait) throw tooManyRequests(wait);
  const { dbMs, ageS } = await ping(ctx);
  const body: HealthDbResponse = { db: 'up', db_ms: dbMs, age_s: ageS };
  return ok(body);
}

/**
 * POST /api/v1/sweep: the scheduled keep-alive visit (.github/workflows/keep-alive.yml). The
 * hosted platform pauses a backend nobody uses for a week; one real query now and then prevents
 * that. No sign-in, because it gives nothing away and changes nothing.
 */
export async function sweep(ctx: Ctx): Promise<Response> {
  const wait = ctx.svc.limits.sweep.take(ctx.clientAddress);
  if (wait) throw tooManyRequests(wait);
  await ping(ctx);
  return ok({ db: 'up' });
}
