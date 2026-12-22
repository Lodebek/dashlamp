/**
 * Decisions, their append-only event log, standing rules and parked ideas.
 * Owner-scoped: ownerId is always $1.
 */
import type { DecisionEvent, DecisionEventType, DecisionScope, DecisionStatus, StandingRule } from '@dashlamp/core';
import type { Queryable } from '../db/types.js';
import { ep, num, numOrNull, translating } from './shared.js';

export interface DecisionRow {
  decision_id: string;
  scope: DecisionScope;
  project_slug: string | null;
  summary: string;
  status: DecisionStatus;
  source: 'mcp' | 'web';
  superseded_by: string | null;
  created_at: number;
  decided_at: number | null;
}

const DECISION_COLUMNS = `d.id as decision_id, d.scope, p.slug as project_slug, d.summary, d.status, d.source, d.superseded_by,
            ${ep('d.created_at')}, ${ep('d.decided_at')}`;

function normaliseDecision(r: DecisionRow): DecisionRow {
  return { ...r, created_at: num(r.created_at), decided_at: numOrNull(r.decided_at) };
}

export interface DecisionFilter {
  status?: DecisionStatus;
  /** Free-text search. Typo-tolerant when pg_trgm is installed, plain substring match otherwise. */
  query?: string;
  trigram: boolean;
  limit: number;
}

function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export async function listDecisions(ownerId: string, db: Queryable, f: DecisionFilter): Promise<DecisionRow[]> {
  const status = f.status ?? null;
  if (f.query && f.trigram) {
    const { rows } = await db.query<DecisionRow>(
      `select ${DECISION_COLUMNS}
         from public.decisions d
         left join public.projects p on p.owner_id = $1 and p.id = d.project_id
        where d.owner_id = $1 and ($2::text is null or d.status = $2)
          and (d.summary ilike $3 or extensions.similarity(d.summary, $4) > 0.2)
        order by extensions.similarity(d.summary, $4) desc, d.created_at desc
        limit $5`,
      [ownerId, status, likePattern(f.query), f.query, f.limit],
    );
    return rows.map(normaliseDecision);
  }
  if (f.query) {
    const { rows } = await db.query<DecisionRow>(
      `select ${DECISION_COLUMNS}
         from public.decisions d
         left join public.projects p on p.owner_id = $1 and p.id = d.project_id
        where d.owner_id = $1 and ($2::text is null or d.status = $2) and d.summary ilike $3
        order by d.created_at desc
        limit $4`,
      [ownerId, status, likePattern(f.query), f.limit],
    );
    return rows.map(normaliseDecision);
  }
  const { rows } = await db.query<DecisionRow>(
    `select ${DECISION_COLUMNS}
       from public.decisions d
       left join public.projects p on p.owner_id = $1 and p.id = d.project_id
      where d.owner_id = $1 and ($2::text is null or d.status = $2)
      order by d.created_at desc, d.id
      limit $3`,
    [ownerId, status, f.limit],
  );
  return rows.map(normaliseDecision);
}

export interface DecisionForUpdate extends DecisionRow {
  project_id: string | null;
}

/** Reads one decision and locks its row until the transaction ends. */
export async function lockDecision(ownerId: string, db: Queryable, decisionId: string): Promise<DecisionForUpdate | null> {
  const { rows } = await db.query<DecisionForUpdate>(
    `select ${DECISION_COLUMNS}, d.project_id
       from public.decisions d
       left join public.projects p on p.owner_id = $1 and p.id = d.project_id
      where d.owner_id = $1 and d.id = $2
        for update of d`,
    [ownerId, decisionId],
  );
  return rows[0] ? (normaliseDecision(rows[0]) as DecisionForUpdate) : null;
}

export async function insertDecision(
  ownerId: string,
  db: Queryable,
  d: { scope: DecisionScope; projectId: string | null; summary: string; status: 'PROPOSED' | 'ACTIVE'; source: 'mcp' | 'web'; now: number },
): Promise<DecisionForUpdate> {
  const { rows } = await db.query<{ decision_id: string }>(
    `insert into public.decisions (owner_id, scope, project_id, summary, status, source, created_at, decided_at)
     values ($1, $2, $3, $4, $5, $6, to_timestamp($7), case when $5 = 'ACTIVE' then to_timestamp($7) end)
     returning id as decision_id`,
    [ownerId, d.scope, d.projectId, d.summary, d.status, d.source, d.now],
  );
  return (await lockDecision(ownerId, db, rows[0]!.decision_id))!;
}

/** Moves a decision from one of `from` to `to`. Returns false when its status was not in `from`. */
export async function setDecisionStatus(
  ownerId: string,
  db: Queryable,
  decisionId: string,
  t: { from: readonly DecisionStatus[]; to: DecisionStatus; supersededBy: string | null; now: number },
): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `update public.decisions
        set status = $4, superseded_by = $5, decided_at = to_timestamp($6)
      where owner_id = $1 and id = $2 and status = any($3::text[])
      returning id`,
    [ownerId, decisionId, [...t.from], t.to, t.supersededBy, t.now],
  );
  return rows.length === 1;
}

export async function countDecisions(ownerId: string, db: Queryable, status: DecisionStatus): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from public.decisions where owner_id = $1 and status = $2`,
    [ownerId, status],
  );
  return num(rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------------------------
// decision_events (append-only)
// ---------------------------------------------------------------------------------------------

/**
 * Appends one event. event_seq is taken from the sequence now, at event time. A per-owner
 * transaction lock makes one owner's events commit in sequence order, so a PC that has seen event N
 * can never later miss an event numbered below N. Call inside a transaction.
 */
export async function appendDecisionEvent(
  ownerId: string,
  db: Queryable,
  e: { decisionId: string; projectId: string | null; type: DecisionEventType; summary: string; replacedBySummary: string | null; now: number },
): Promise<DecisionEvent> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('dashlamp.decision_events:' || $1::text, 0))`, [ownerId]);
  const { rows } = await db.query<DecisionEvent & { replaced_by_summary: string | null }>(
    `insert into public.decision_events (owner_id, decision_id, project_id, event_type, summary, replaced_by_summary, created_at)
     values ($1, $2, $3, $4, $5, $6, to_timestamp($7))
     returning event_seq::float8 as event_seq, decision_id,
               (select p.slug from public.projects p where p.owner_id = $1 and p.id = $3) as project_slug,
               event_type, summary, replaced_by_summary, ${ep('created_at')}`,
    [ownerId, e.decisionId, e.projectId, e.type, e.summary, e.replacedBySummary, e.now],
  );
  return toEvent(rows[0]!);
}

function toEvent(r: DecisionEvent & { replaced_by_summary?: string | null }): DecisionEvent {
  const ev: DecisionEvent = {
    event_seq: num(r.event_seq),
    decision_id: r.decision_id,
    project_slug: r.project_slug ?? null,
    event_type: r.event_type,
    summary: r.summary,
    created_at: num(r.created_at),
  };
  if (r.replaced_by_summary) ev.replaced_by_summary = r.replaced_by_summary;
  return ev;
}

export async function listEventsAfter(ownerId: string, db: Queryable, afterSeq: number, limit: number): Promise<DecisionEvent[]> {
  const { rows } = await db.query<DecisionEvent & { replaced_by_summary: string | null }>(
    `select e.event_seq::float8 as event_seq, e.decision_id, p.slug as project_slug, e.event_type, e.summary,
            e.replaced_by_summary, ${ep('e.created_at')}
       from public.decision_events e
       left join public.projects p on p.owner_id = $1 and p.id = e.project_id
      where e.owner_id = $1 and e.event_seq > $2
      order by e.event_seq
      limit $3`,
    [ownerId, afterSeq, limit],
  );
  return rows.map(toEvent);
}

// ---------------------------------------------------------------------------------------------
// standing_rules
// ---------------------------------------------------------------------------------------------

export interface RuleRow extends StandingRule {
  created_at: number;
  updated_at: number;
}

const RULE_COLUMNS = `r.id as rule_id, p.slug as project_slug, r.body, r.priority, r.enabled, ${ep('r.created_at')}, ${ep('r.updated_at')}`;

function normaliseRule(r: RuleRow): RuleRow {
  return { ...r, priority: num(r.priority), created_at: num(r.created_at), updated_at: num(r.updated_at) };
}

/** All rules; enabled first, then by priority (higher number first, as core orders them), then oldest first. */
export async function listRules(ownerId: string, db: Queryable): Promise<RuleRow[]> {
  const { rows } = await db.query<RuleRow>(
    `select ${RULE_COLUMNS}
       from public.standing_rules r
       left join public.projects p on p.owner_id = $1 and p.id = r.project_id
      where r.owner_id = $1
      order by r.enabled desc, r.priority desc, r.created_at, r.id`,
    [ownerId],
  );
  return rows.map(normaliseRule);
}

export async function listEnabledRules(ownerId: string, db: Queryable): Promise<StandingRule[]> {
  const { rows } = await db.query<StandingRule>(
    `select r.id as rule_id, p.slug as project_slug, r.body, r.priority, r.enabled
       from public.standing_rules r
       left join public.projects p on p.owner_id = $1 and p.id = r.project_id
      where r.owner_id = $1 and r.enabled
      order by r.priority desc, r.created_at, r.id`,
    [ownerId],
  );
  return rows.map((r) => ({ ...r, priority: num(r.priority) }));
}

async function getRule(ownerId: string, db: Queryable, ruleId: string): Promise<RuleRow | null> {
  const { rows } = await db.query<RuleRow>(
    `select ${RULE_COLUMNS}
       from public.standing_rules r
       left join public.projects p on p.owner_id = $1 and p.id = r.project_id
      where r.owner_id = $1 and r.id = $2`,
    [ownerId, ruleId],
  );
  return rows[0] ? normaliseRule(rows[0]) : null;
}

export async function insertRule(
  ownerId: string,
  db: Queryable,
  r: { projectId: string | null; body: string; priority: number; enabled: boolean; now: number },
): Promise<RuleRow> {
  const { rows } = await translating(
    () =>
      db.query<{ id: string }>(
        `insert into public.standing_rules (owner_id, project_id, body, priority, enabled, created_at, updated_at)
         values ($1, $2, $3, $4, $5, to_timestamp($6), to_timestamp($6))
         returning id`,
        [ownerId, r.projectId, r.body, r.priority, r.enabled, r.now],
      ),
    {},
  );
  return (await getRule(ownerId, db, rows[0]!.id))!;
}

export async function updateRule(
  ownerId: string,
  db: Queryable,
  ruleId: string,
  r: { body?: string; priority?: number; enabled?: boolean; now: number },
): Promise<RuleRow | null> {
  const { rows } = await translating(
    () =>
      db.query<{ id: string }>(
        `update public.standing_rules
            set body = coalesce($3, body), priority = coalesce($4, priority), enabled = coalesce($5, enabled),
                updated_at = to_timestamp($6)
          where owner_id = $1 and id = $2
          returning id`,
        [ownerId, ruleId, r.body ?? null, r.priority ?? null, r.enabled ?? null, r.now],
      ),
    {},
  );
  return rows[0] ? getRule(ownerId, db, ruleId) : null;
}

export async function deleteRule(ownerId: string, db: Queryable, ruleId: string): Promise<boolean> {
  const { rows } = await db.query<{ id: string }>(
    `delete from public.standing_rules where owner_id = $1 and id = $2 returning id`,
    [ownerId, ruleId],
  );
  return rows.length === 1;
}

// ---------------------------------------------------------------------------------------------
// parking_lot
// ---------------------------------------------------------------------------------------------

export async function insertParkedIdea(
  ownerId: string,
  db: Queryable,
  i: { projectId: string | null; body: string; source: 'mcp' | 'web'; now: number },
): Promise<{ idea_id: string; created_at: number }> {
  const { rows } = await db.query<{ idea_id: string; created_at: number }>(
    `insert into public.parking_lot (owner_id, project_id, body, source, created_at)
     values ($1, $2, $3, $4, to_timestamp($5))
     returning id as idea_id, ${ep('created_at')}`,
    [ownerId, i.projectId, i.body, i.source, i.now],
  );
  return { idea_id: rows[0]!.idea_id, created_at: num(rows[0]!.created_at) };
}

export async function countParkedIdeas(ownerId: string, db: Queryable): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from public.parking_lot where owner_id = $1`, [ownerId]);
  return num(rows[0]?.n ?? 0);
}
