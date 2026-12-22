import { PRODUCT } from '@dashlamp/core';
import type { HealthDbResponse, HealthResponse } from '../api-types.js';
import type { Ctx } from '../context.js';
import { pingDatabase } from '../data/platform.js';
import { ApiFailure } from '../http/errors.js';
import { ok } from '../http/respond.js';

/** GET /api/health: the process answers. Never touches the database. */
export async function health(ctx: Ctx): Promise<Response> {
  const body: HealthResponse = { service: PRODUCT.slug, time: ctx.now() };
  return ok(body);
}

/** GET /api/health/db: one trivial query and how long it took (the demo's live check). */
export async function healthDb(ctx: Ctx): Promise<Response> {
  const started = performance.now();
  try {
    await pingDatabase(ctx.svc.db);
  } catch {
    throw new ApiFailure(503, 'db_unavailable', 'The database did not answer. If it was asleep it may be waking up; try again in a few seconds.', {
      'retry-after': '5',
    });
  }
  const body: HealthDbResponse = { db: 'up', db_ms: Math.round((performance.now() - started) * 10) / 10 };
  return ok(body);
}
