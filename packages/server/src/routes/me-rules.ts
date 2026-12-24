/**
 * Standing rules (every edit needs a recent sign-in) and the decision log (contract: "Rules and
 * decisions"). Only a signed-in person can make a decision ACTIVE or change a rule
 * (security invariant 8); agents can only propose, through MCP.
 */
import { CAPS, type DecisionEvent, type DecisionStatus } from '@dashlamp/core';
import type { DecisionActionResponse, DecisionInfo, DecisionsResponse, RuleResponse, RulesResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import { requireActionCheck } from '../lock.js';
import type { Ctx, Services } from '../context.js';
import { hasTrigram } from '../data/platform.js';
import type { Queryable } from '../db/types.js';
import {
  appendDecisionEvent,
  deleteRule,
  insertDecision,
  insertRule,
  listDecisions,
  listRules,
  lockDecision,
  setDecisionStatus,
  updateRule,
  type DecisionForUpdate,
  type DecisionRow,
} from '../data/decisions.js';
import { ensureProjects, projectIdForSlug } from '../data/sessions.js';
import { DataConflict } from '../data/shared.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, conflict, notFound } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, hasControlOrBidi, optBool, optInt, optNullableString, optString, pathUuid, reqString } from '../http/validate.js';

/** Same rule as core's project slugs: lowercase words of letters and digits joined by single dashes. */
export const SLUG_RULES = {
  max: 60,
  pattern: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  patternHint: 'must be lowercase letters, digits and single dashes (like my-project)',
} as const;

export async function projectIdFor(ownerId: string, db: Queryable, slug: string | null): Promise<string | null> {
  if (slug === null) return null;
  await ensureProjects(ownerId, db, [slug]);
  return projectIdForSlug(ownerId, db, slug);
}

const ruleLimit = () =>
  conflict('rule_limit', 'You already have 5 enabled rules for this scope (global, or this project). Disable or delete one first.');

/** GET /api/v1/me/rules */
export async function meRulesList(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const res: RulesResponse = { rules: await listRules(user.userId, ctx.svc.db), limits: { enabled_per_scope: 5, body_chars: CAPS.ruleBody } };
  return ok(res);
}

/** POST /api/v1/me/rules */
export async function meRuleCreate(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx, { fresh: true });
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['project_slug', 'body', 'priority', 'enabled']);
  await requireActionCheck(ctx, user.userId, body);
  const slug = optNullableString(body, 'project_slug', SLUG_RULES) ?? null;
  const text = reqString(body, 'body', { max: CAPS.ruleBody });
  const priority = optInt(body, 'priority', 0, 1000) ?? 100;
  const enabled = optBool(body, 'enabled') ?? true;
  try {
    const rule = await svc.db.transaction(async (tx) =>
      insertRule(user.userId, tx, { projectId: await projectIdFor(user.userId, tx, slug), body: text, priority, enabled, now: ctx.now() }),
    );
    const res: RuleResponse = { rule };
    return ok(res, 201);
  } catch (err) {
    if (err instanceof DataConflict && err.kind === 'rule_cap') throw ruleLimit();
    throw err;
  }
}

/** PATCH /api/v1/me/rules/:id */
export async function meRuleUpdate(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx, { fresh: true });
  const id = pathUuid(ctx.params['id']);
  const missing = () => notFound('rule_not_found', 'No such rule.');
  if (!id) throw missing();
  const body = expectObject(await readJsonBody(ctx.request, svc.config.maxBodyBytes), ['body', 'priority', 'enabled']);
  await requireActionCheck(ctx, user.userId, body);
  const patch = {
    body: optString(body, 'body', { max: CAPS.ruleBody }),
    priority: optInt(body, 'priority', 0, 1000),
    enabled: optBool(body, 'enabled'),
  };
  if (patch.body === undefined && patch.priority === undefined && patch.enabled === undefined) {
    throw badRequest('nothing_to_change', 'Send at least one of body, priority or enabled.');
  }
  try {
    const rule = await updateRule(user.userId, svc.db, id, { ...patch, now: ctx.now() });
    if (!rule) throw missing();
    const res: RuleResponse = { rule };
    return ok(res);
  } catch (err) {
    if (err instanceof DataConflict && err.kind === 'rule_cap') throw ruleLimit();
    throw err;
  }
}

/** DELETE /api/v1/me/rules/:id */
export async function meRuleDelete(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx, { fresh: true });
  const id = pathUuid(ctx.params['id']);
  await requireActionCheck(ctx, user.userId, null);
  if (!id || !(await deleteRule(user.userId, ctx.svc.db, id))) throw notFound('rule_not_found', 'No such rule.');
  return ok({ rule_id: id, deleted: true });
}

// ---------------------------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------------------------

const STATUSES: readonly DecisionStatus[] = ['PROPOSED', 'ACTIVE', 'SUPERSEDED', 'KILLED'];

export function toDecisionInfo(d: DecisionRow): DecisionInfo {
  return {
    decision_id: d.decision_id,
    scope: d.scope,
    project_slug: d.project_slug,
    summary: d.summary,
    status: d.status,
    source: d.source,
    superseded_by: d.superseded_by,
    created_at: d.created_at,
    decided_at: d.decided_at,
  };
}

export function trigramAvailable(svc: Services): Promise<boolean> {
  if (svc.config.trigram !== undefined) return Promise.resolve(svc.config.trigram);
  svc.trigram ??= hasTrigram(svc.db).catch(() => false);
  return svc.trigram;
}

/** GET /api/v1/me/decisions?status=ACTIVE&q=text&limit=50 */
export async function meDecisionsList(ctx: Ctx): Promise<Response> {
  const user = await requireUser(ctx);
  const sp = ctx.url.searchParams;
  for (const key of sp.keys()) {
    if (key !== 'status' && key !== 'q' && key !== 'limit') throw badRequest('unknown_parameter', 'Unknown query parameter.');
  }
  const status = sp.get('status');
  if (status !== null && !STATUSES.includes(status as DecisionStatus)) {
    throw badRequest('invalid_parameter', 'status must be PROPOSED, ACTIVE, SUPERSEDED or KILLED.');
  }
  const q = sp.get('q')?.trim() || undefined;
  if (q !== undefined && (q.length > 100 || hasControlOrBidi(q))) throw badRequest('invalid_parameter', 'q must be one line of at most 100 characters.');
  const limitText = sp.get('limit');
  const limit = limitText === null ? 100 : Number(limitText);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw badRequest('invalid_parameter', 'limit must be a whole number from 1 to 200.');
  const trigram = q !== undefined && (await trigramAvailable(ctx.svc));
  const rows = await listDecisions(user.userId, ctx.svc.db, {
    ...(status !== null ? { status: status as DecisionStatus } : {}),
    ...(q !== undefined ? { query: q } : {}),
    trigram,
    limit,
  });
  const res: DecisionsResponse = { decisions: rows.map(toDecisionInfo), search: q === undefined ? null : trigram ? 'trigram' : 'substring' };
  return ok(res);
}

type DecisionAction = 'approve' | 'kill' | 'supersede';

const notProposed = (d: DecisionForUpdate) =>
  conflict('decision_not_proposed', `This decision is ${d.status.toLowerCase()}, so it cannot be approved.`);

async function approveLocked(ownerId: string, tx: Queryable, d: DecisionForUpdate, now: number): Promise<DecisionEvent> {
  if (!(await setDecisionStatus(ownerId, tx, d.decision_id, { from: ['PROPOSED'], to: 'ACTIVE', supersededBy: null, now }))) {
    throw notProposed(d);
  }
  return appendDecisionEvent(ownerId, tx, {
    decisionId: d.decision_id,
    projectId: d.project_id,
    type: 'APPROVED',
    summary: d.summary,
    replacedBySummary: null,
    now,
  });
}

/** POST /api/v1/me/decisions/:id/approve|kill|supersede */
export function meDecisionAction(action: DecisionAction) {
  return async (ctx: Ctx): Promise<Response> => {
    const { svc } = ctx;
    const user = await requireUser(ctx);
    const owner = user.userId;
    const id = pathUuid(ctx.params['id']);
    const missing = () => notFound('decision_not_found', 'No such decision.');
    if (!id) throw missing();
    const body = expectObject(
      await readJsonBody(ctx.request, svc.config.maxBodyBytes),
      action === 'supersede' ? ['summary', 'replaced_by'] : [],
    );
    let newSummary: string | undefined;
    let replacedBy: string | null = null;
    if (action === 'supersede') {
      newSummary = optString(body, 'summary', { max: CAPS.decisionSummary });
      if (body['replaced_by'] !== undefined) {
        replacedBy = pathUuid(typeof body['replaced_by'] === 'string' ? body['replaced_by'] : undefined);
        if (!replacedBy) throw badRequest('invalid_field', 'Field "replaced_by" must be a decision id.');
      }
      if ((newSummary === undefined) === (replacedBy === null)) {
        throw badRequest('invalid_body', 'Send either "summary" (the new decision text) or "replaced_by" (an existing decision id), not both.');
      }
      if (replacedBy === id) throw badRequest('invalid_field', 'A decision cannot supersede itself.');
    }
    const now = ctx.now();

    const res = await svc.db.transaction(async (tx): Promise<DecisionActionResponse> => {
      const d = await lockDecision(owner, tx, id);
      if (!d) throw missing();
      const events: DecisionEvent[] = [];

      if (action === 'approve') {
        if (d.status !== 'PROPOSED') throw notProposed(d);
        events.push(await approveLocked(owner, tx, d, now));
        return { decision: toDecisionInfo((await lockDecision(owner, tx, id))!), events };
      }

      if (action === 'kill') {
        if (d.status === 'PROPOSED') {
          // Never active, so no session was ever told: nothing to retract, no event.
          await setDecisionStatus(owner, tx, id, { from: ['PROPOSED'], to: 'KILLED', supersededBy: null, now });
        } else if (d.status === 'ACTIVE') {
          await setDecisionStatus(owner, tx, id, { from: ['ACTIVE'], to: 'KILLED', supersededBy: null, now });
          events.push(
            await appendDecisionEvent(owner, tx, { decisionId: id, projectId: d.project_id, type: 'KILLED', summary: d.summary, replacedBySummary: null, now }),
          );
        } else {
          throw conflict('decision_closed', `This decision is already ${d.status.toLowerCase()}.`);
        }
        return { decision: toDecisionInfo((await lockDecision(owner, tx, id))!), events };
      }

      // supersede: only an ACTIVE decision can be superseded; its replacement becomes ACTIVE.
      if (d.status !== 'ACTIVE') throw conflict('decision_not_active', 'Only an active decision can be superseded.');
      let replacement: DecisionForUpdate;
      if (newSummary !== undefined) {
        replacement = await insertDecision(owner, tx, {
          scope: d.scope,
          projectId: d.project_id,
          summary: newSummary,
          status: 'PROPOSED',
          source: 'web',
          now,
        });
        events.push(await approveLocked(owner, tx, replacement, now));
      } else {
        const other = await lockDecision(owner, tx, replacedBy!);
        if (!other) throw notFound('decision_not_found', 'The replacement decision does not exist.');
        if (other.status === 'PROPOSED') events.push(await approveLocked(owner, tx, other, now));
        else if (other.status !== 'ACTIVE') throw conflict('decision_closed', 'The replacement decision is no longer open.');
        replacement = other;
      }
      await setDecisionStatus(owner, tx, id, { from: ['ACTIVE'], to: 'SUPERSEDED', supersededBy: replacement.decision_id, now });
      events.push(
        await appendDecisionEvent(owner, tx, {
          decisionId: id,
          projectId: d.project_id,
          type: 'SUPERSEDED',
          summary: d.summary,
          replacedBySummary: replacement.summary,
          now,
        }),
      );
      return {
        decision: toDecisionInfo((await lockDecision(owner, tx, id))!),
        replacement: toDecisionInfo((await lockDecision(owner, tx, replacement.decision_id))!),
        events,
      };
    });
    return ok(res);
  };
}
