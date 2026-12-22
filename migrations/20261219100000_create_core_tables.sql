-- create core tables
--
-- Awaydesk schema, first migration. Applied by the hosting platform on deploy (one transaction per
-- file, name order, forward only) and by the dev runner in src/db/migrate.ts for local work and tests.
-- Never edit this file once it has been applied anywhere: add a new, later file instead.
--
-- Rules this file follows (platform notes, section 3):
--   * Tables live in "public". Nothing here creates or changes anything in "auth" or "amplify".
--   * Owner columns are text and reference auth."user"(id) on delete cascade.
--   * Row-level security is enabled on every table, with one policy per operation for the
--     "authenticated" role, each written as (select auth.uid()) = owner_id.
--   * No COMMIT, no CREATE ROLE, no ALTER SYSTEM.
--
-- Two ways in, two kinds of enforcement:
--   1. The app's own API connects as the platform's admin login, which bypasses RLS. Every query it
--      runs lives in packages/server/src/data and is filtered by owner_id = $1, where $1 comes from a
--      verified sign-in or token, never from the request body.
--   2. The platform's data API lets a signed-in browser query tables directly as "authenticated".
--      For that path the policies below decide. On top of that, "authenticated" is granted SELECT
--      only, and only on columns that are safe to show their owner: every write goes through the
--      app's API, which enforces fresh sign-in, signature checks and the decision event log. The
--      insert, update and delete policies still exist, so that a future grant can never open
--      another person's rows (the test suite grants them temporarily and attacks them).
--
-- Cross-tenant references are impossible by construction: every reference from one owned table to
-- another is a composite foreign key on (owner_id, id), so a row can only point at rows of the
-- same owner, even for a client that bypasses RLS.
--
-- Length caps mirror CAPS in packages/core/src/types.ts. The API enforces them first; these CHECKs
-- are the backstop.

---------------------------------------------------------------------------------------------------
-- devices: a PC (paired by code) or a phone/tablet (registered with its public signing key)
---------------------------------------------------------------------------------------------------
create table public.devices (
  id             uuid primary key default gen_random_uuid(),
  owner_id       text not null default auth.uid() references auth."user"(id) on delete cascade,
  kind           text not null check (kind in ('pc', 'phone')),
  name           text not null check (char_length(name) between 1 and 60),          -- CAPS.deviceName
  platform       text check (platform is null or char_length(platform) between 1 and 40),
  public_key_jwk jsonb check (public_key_jwk is null or octet_length(public_key_jwk::text) <= 1024),
  fingerprint    text check (fingerprint is null or fingerprint ~ '^[0-9a-f]{4}(-[0-9a-f]{4}){4}$'),
  away           boolean not null default false,
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz,
  revoked_at     timestamptz,
  constraint devices_owner_id_id_key unique (owner_id, id),
  constraint devices_phone_has_key check ((kind = 'phone') = (public_key_jwk is not null)),
  constraint devices_phone_has_fingerprint check ((kind = 'phone') = (fingerprint is not null)),
  constraint devices_pc_has_platform check (kind = 'phone' or platform is not null)
);
-- One live registration per key per account.
create unique index devices_owner_fingerprint_live_key on public.devices (owner_id, fingerprint)
  where kind = 'phone' and revoked_at is null;

alter table public.devices enable row level security;
create policy devices_select_own on public.devices for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy devices_insert_own on public.devices for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy devices_update_own on public.devices for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy devices_delete_own on public.devices for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.devices to authenticated;

---------------------------------------------------------------------------------------------------
-- pairing_codes: a PC asking to be paired. owner_id stays null until a signed-in person approves.
-- Only hashes are stored: sha256 of the code the person types and of the PC's poll secret.
-- No token is ever stored here: the PC's token is minted at claim time and only its hash is kept.
---------------------------------------------------------------------------------------------------
create table public.pairing_codes (
  id           uuid primary key default gen_random_uuid(),
  code_hash    text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  poll_hash    text not null check (poll_hash ~ '^[0-9a-f]{64}$'),
  pc_name      text not null check (char_length(pc_name) between 1 and 60),       -- CAPS.deviceName
  pc_platform  text not null check (char_length(pc_platform) between 1 and 40),
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  owner_id     text references auth."user"(id) on delete cascade,
  device_id    uuid,
  approved_at  timestamptz,
  claimed_at   timestamptz,
  constraint pairing_codes_code_hash_key unique (code_hash),
  constraint pairing_codes_poll_hash_key unique (poll_hash),
  constraint pairing_codes_device_fk foreign key (owner_id, device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint pairing_codes_approval_is_complete check (
    (owner_id is null) = (approved_at is null) and (owner_id is null) = (device_id is null)
  ),
  constraint pairing_codes_claim_after_approval check (claimed_at is null or approved_at is not null),
  constraint pairing_codes_expiry_after_creation check (expires_at > created_at)
);
create index pairing_codes_owner_idx on public.pairing_codes (owner_id);

alter table public.pairing_codes enable row level security;
create policy pairing_codes_select_own on public.pairing_codes for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy pairing_codes_insert_own on public.pairing_codes for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy pairing_codes_update_own on public.pairing_codes for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy pairing_codes_delete_own on public.pairing_codes for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grant: nothing in this table is useful to a browser.

---------------------------------------------------------------------------------------------------
-- api_tokens: sha256 of each token and its scope. The plaintext is shown once and never stored.
---------------------------------------------------------------------------------------------------
create table public.api_tokens (
  id            uuid primary key default gen_random_uuid(),
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  scope         text not null check (scope in ('pc', 'mcp', 'demo')),
  key_id        text not null check (key_id ~ '^[0-9a-f]{16}$'),
  token_hash    text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  label         text not null check (char_length(label) between 1 and 60),
  device_id     uuid,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  expires_at    timestamptz,
  revoked_at    timestamptz,
  constraint api_tokens_owner_id_id_key unique (owner_id, id),
  constraint api_tokens_key_id_key unique (key_id),
  constraint api_tokens_token_hash_key unique (token_hash),
  constraint api_tokens_device_fk foreign key (owner_id, device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint api_tokens_pc_token_has_device check ((scope = 'pc') = (device_id is not null))
);

alter table public.api_tokens enable row level security;
create policy api_tokens_select_own on public.api_tokens for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy api_tokens_insert_own on public.api_tokens for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy api_tokens_update_own on public.api_tokens for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy api_tokens_delete_own on public.api_tokens for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- Not key_id, not token_hash.
grant select (id, owner_id, scope, label, device_id, created_at, last_used_at, expires_at, revoked_at)
  on public.api_tokens to authenticated;

---------------------------------------------------------------------------------------------------
-- projects: one row per (owner, project slug) seen from a PC or named by a rule or decision
---------------------------------------------------------------------------------------------------
create table public.projects (
  id          uuid primary key default gen_random_uuid(),
  owner_id    text not null default auth.uid() references auth."user"(id) on delete cascade,
  slug        text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),               -- CAPS.projectName
  name        text not null check (char_length(name) between 1 and 80),              -- CAPS.projectName
  created_at  timestamptz not null default now(),
  constraint projects_owner_id_id_key unique (owner_id, id),
  constraint projects_owner_slug_key unique (owner_id, slug)
);

alter table public.projects enable row level security;
create policy projects_select_own on public.projects for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy projects_insert_own on public.projects for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy projects_update_own on public.projects for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy projects_delete_own on public.projects for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.projects to authenticated;

---------------------------------------------------------------------------------------------------
-- sessions: the PC's current picture, replaced wholesale on every sync from that PC.
-- UNRESPONSIVE is never stored: the server derives it when a PC goes quiet.
---------------------------------------------------------------------------------------------------
create table public.sessions (
  owner_id        text not null default auth.uid() references auth."user"(id) on delete cascade,
  pc_device_id    uuid not null,
  session_id      uuid not null,
  project_id      uuid not null,
  adapter         text not null check (adapter in ('claude-code', 'antigravity', 'codex', 'cursor', 'copilot')),
  title           text not null check (char_length(title) <= 100),                     -- CAPS.title
  status          text not null check (status in ('WORKING', 'NEEDS_YOU', 'PERMISSION', 'QUESTION', 'IDLE', 'DONE')),
  current_task    text check (current_task is null or char_length(current_task) <= 140), -- CAPS.currentTask
  last_event_seq  bigint not null default 0 check (last_event_seq >= 0),
  updated_at      timestamptz not null,
  synced_at       timestamptz not null default now(),
  constraint sessions_pkey primary key (owner_id, pc_device_id, session_id),
  constraint sessions_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint sessions_project_fk foreign key (owner_id, project_id)
    references public.projects (owner_id, id) on delete cascade
);

alter table public.sessions enable row level security;
create policy sessions_select_own on public.sessions for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy sessions_insert_own on public.sessions for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy sessions_update_own on public.sessions for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy sessions_delete_own on public.sessions for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.sessions to authenticated;

---------------------------------------------------------------------------------------------------
-- waits: an agent turn blocked on the person. Closed waits are kept briefly (so a late reply can be
-- told "this session moved on") but their text is wiped the moment they close.
---------------------------------------------------------------------------------------------------
create table public.waits (
  owner_id           text not null default auth.uid() references auth."user"(id) on delete cascade,
  pc_device_id       uuid not null,
  wait_event_id      uuid not null,
  session_id         uuid not null,
  kind               text not null check (kind in ('stop', 'permission', 'question')),
  answerable         boolean not null,
  assistant_excerpt  text not null check (char_length(assistant_excerpt) <= 4000),   -- CAPS.assistantExcerpt
  detail_json        text not null default '{}' check (char_length(detail_json) <= 2000), -- CAPS.waitDetailJson
  redactions         text[] not null default '{}' check (cardinality(redactions) <= 100),
  opened_at          timestamptz not null,
  closed_at          timestamptz,
  constraint waits_pkey primary key (owner_id, pc_device_id, wait_event_id),
  constraint waits_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint waits_closed_wait_is_wiped check (
    closed_at is null or (assistant_excerpt = '' and detail_json = '{}')
  )
);
create index waits_open_idx on public.waits (owner_id, pc_device_id) where closed_at is null;

alter table public.waits enable row level security;
create policy waits_select_own on public.waits for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy waits_insert_own on public.waits for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy waits_update_own on public.waits for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy waits_delete_own on public.waits for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.waits to authenticated;

---------------------------------------------------------------------------------------------------
-- pending_replies: a SignedReply relayed from a phone to a PC. The server cannot produce one; it
-- stores the phone's bytes until the PC acknowledges them, then wipes them. The CHECK below makes
-- "payload present" and "still queued" the same fact, so an acknowledged reply cannot keep its text.
---------------------------------------------------------------------------------------------------
create table public.pending_replies (
  owner_id        text not null default auth.uid() references auth."user"(id) on delete cascade,
  reply_id        uuid not null,
  device_id       uuid not null,
  pc_device_id    uuid not null,
  session_id      uuid not null,
  wait_event_id   uuid not null,
  action          text not null check (action in ('reply', 'permission_allow', 'permission_deny', 'question_answer', 'release')),
  signed          jsonb check (signed is null or octet_length(signed::text) <= 16384),
  status          text not null default 'queued' check (status in ('queued', 'delivered', 'rejected', 'expired', 'withdrawn')),
  reason          text check (reason is null or reason in (
                    'malformed', 'unsupported_version', 'unknown_device', 'revoked_device', 'bad_signature',
                    'replayed', 'not_yet_valid', 'expired', 'lifetime_too_long', 'wrong_pc', 'no_such_wait',
                    'action_not_allowed_for_wait', 'payload_invalid')),
  created_at      timestamptz not null,
  expires_at      timestamptz not null,
  settled_at      timestamptz,
  constraint pending_replies_pkey primary key (owner_id, reply_id),
  constraint pending_replies_phone_fk foreign key (owner_id, device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint pending_replies_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint pending_replies_payload_only_while_queued check ((status = 'queued') = (signed is not null)),
  constraint pending_replies_reason_only_when_rejected check (reason is null or status = 'rejected'),
  constraint pending_replies_settled_when_not_queued check ((status = 'queued') = (settled_at is null))
);
-- One reply on its way per wait. A second one is refused with a clear 409.
create unique index pending_replies_one_queued_per_wait on public.pending_replies (owner_id, pc_device_id, wait_event_id)
  where status = 'queued';
create index pending_replies_recent_idx on public.pending_replies (owner_id, created_at desc);
create index pending_replies_queued_expiry_idx on public.pending_replies (expires_at) where status = 'queued';

alter table public.pending_replies enable row level security;
create policy pending_replies_select_own on public.pending_replies for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy pending_replies_insert_own on public.pending_replies for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy pending_replies_update_own on public.pending_replies for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy pending_replies_delete_own on public.pending_replies for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- Delivery state only; the signed payload stays server-side.
grant select (owner_id, reply_id, device_id, pc_device_id, session_id, wait_event_id, action, status, reason,
              created_at, expires_at, settled_at)
  on public.pending_replies to authenticated;

---------------------------------------------------------------------------------------------------
-- decisions: proposed by agents (MCP) or written by the person; only a person can make one ACTIVE.
---------------------------------------------------------------------------------------------------
create table public.decisions (
  id             uuid primary key default gen_random_uuid(),
  owner_id       text not null default auth.uid() references auth."user"(id) on delete cascade,
  scope          text not null check (scope in ('project', 'global')),
  project_id     uuid,
  summary        text not null check (char_length(summary) between 1 and 400),        -- CAPS.decisionSummary
  status         text not null default 'PROPOSED' check (status in ('PROPOSED', 'ACTIVE', 'SUPERSEDED', 'KILLED')),
  source         text not null check (source in ('mcp', 'web')),
  superseded_by  uuid,
  created_at     timestamptz not null default now(),
  decided_at     timestamptz,
  constraint decisions_owner_id_id_key unique (owner_id, id),
  constraint decisions_scope_matches_project check ((scope = 'global') = (project_id is null)),
  constraint decisions_project_fk foreign key (owner_id, project_id)
    references public.projects (owner_id, id) on delete cascade,
  constraint decisions_superseded_by_fk foreign key (owner_id, superseded_by)
    references public.decisions (owner_id, id),
  constraint decisions_successor_only_when_superseded check (superseded_by is null or status = 'SUPERSEDED')
);
create index decisions_owner_status_idx on public.decisions (owner_id, status, created_at desc);

alter table public.decisions enable row level security;
create policy decisions_select_own on public.decisions for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy decisions_insert_own on public.decisions for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy decisions_update_own on public.decisions for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy decisions_delete_own on public.decisions for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.decisions to authenticated;

---------------------------------------------------------------------------------------------------
-- decision_events: append-only history that sessions are told about. event_seq comes from its own
-- sequence at the moment the event happens (approving an old proposal gets a new, higher number).
---------------------------------------------------------------------------------------------------
create sequence public.decision_event_seq as bigint;

create table public.decision_events (
  event_seq            bigint primary key default nextval('public.decision_event_seq'),
  owner_id             text not null default auth.uid() references auth."user"(id) on delete cascade,
  decision_id          uuid not null,
  project_id           uuid,
  event_type           text not null check (event_type in ('APPROVED', 'SUPERSEDED', 'KILLED')),
  summary              text not null check (char_length(summary) between 1 and 400),
  replaced_by_summary  text check (replaced_by_summary is null or char_length(replaced_by_summary) between 1 and 400),
  created_at           timestamptz not null default now(),
  constraint decision_events_decision_fk foreign key (owner_id, decision_id)
    references public.decisions (owner_id, id) on delete cascade,
  constraint decision_events_project_fk foreign key (owner_id, project_id)
    references public.projects (owner_id, id) on delete cascade,
  constraint decision_events_replacement_only_on_supersede check (replaced_by_summary is null or event_type = 'SUPERSEDED')
);
alter sequence public.decision_event_seq owned by public.decision_events.event_seq;
create index decision_events_owner_seq_idx on public.decision_events (owner_id, event_seq);

-- Append-only. UPDATE and TRUNCATE are always refused. DELETE is refused too, with one exception:
-- when the whole account is being deleted (the cascade from auth."user"), its history goes with it.
create function public.decision_events_append_only() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from auth."user" u where u.id = old.owner_id) then
      return old;
    end if;
  end if;
  raise exception 'decision_events is append-only (% refused)', tg_op
    using errcode = 'AD002', hint = 'Record a new event instead.';
end
$$;

create trigger decision_events_append_only_rows
  before update or delete on public.decision_events
  for each row execute function public.decision_events_append_only();
create trigger decision_events_append_only_truncate
  before truncate on public.decision_events
  for each statement execute function public.decision_events_append_only();

alter table public.decision_events enable row level security;
create policy decision_events_select_own on public.decision_events for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy decision_events_insert_own on public.decision_events for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy decision_events_update_own on public.decision_events for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy decision_events_delete_own on public.decision_events for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.decision_events to authenticated;

---------------------------------------------------------------------------------------------------
-- standing_rules: short rules re-delivered to every session. At most 5 enabled global rules and 5
-- enabled rules per project, per owner, enforced by a trigger (race-safe with a per-owner lock).
---------------------------------------------------------------------------------------------------
create table public.standing_rules (
  id          uuid primary key default gen_random_uuid(),
  owner_id    text not null default auth.uid() references auth."user"(id) on delete cascade,
  project_id  uuid,
  body        text not null check (char_length(body) between 1 and 160),               -- CAPS.ruleBody
  priority    integer not null default 100 check (priority between 0 and 1000),
  enabled     boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint standing_rules_owner_id_id_key unique (owner_id, id),
  constraint standing_rules_project_fk foreign key (owner_id, project_id)
    references public.projects (owner_id, id) on delete cascade
);

create function public.standing_rules_enforce_cap() returns trigger
  language plpgsql
  set search_path = ''
as $$
declare
  enabled_in_scope integer;
begin
  if not new.enabled then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.enabled and old.owner_id = new.owner_id and old.project_id is not distinct from new.project_id then
      return new;
    end if;
  end if;
  -- Serialise rule writes per owner so two concurrent inserts cannot both see 4.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('awaydesk.standing_rules:' || new.owner_id, 0));
  select count(*) into enabled_in_scope
    from public.standing_rules r
   where r.owner_id = new.owner_id
     and r.enabled
     and r.project_id is not distinct from new.project_id
     and r.id <> new.id;
  if enabled_in_scope >= 5 then
    raise exception 'at most 5 enabled rules per scope'
      using errcode = 'AD001', hint = 'Disable or delete a rule first.';
  end if;
  return new;
end
$$;

create trigger standing_rules_enforce_cap
  before insert or update on public.standing_rules
  for each row execute function public.standing_rules_enforce_cap();

alter table public.standing_rules enable row level security;
create policy standing_rules_select_own on public.standing_rules for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy standing_rules_insert_own on public.standing_rules for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy standing_rules_update_own on public.standing_rules for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy standing_rules_delete_own on public.standing_rules for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.standing_rules to authenticated;

---------------------------------------------------------------------------------------------------
-- parking_lot: ideas an agent or the person parked for later
---------------------------------------------------------------------------------------------------
create table public.parking_lot (
  id          uuid primary key default gen_random_uuid(),
  owner_id    text not null default auth.uid() references auth."user"(id) on delete cascade,
  project_id  uuid,
  body        text not null check (char_length(body) between 1 and 300),               -- CAPS.parkedIdea
  source      text not null check (source in ('mcp', 'web')),
  created_at  timestamptz not null default now(),
  constraint parking_lot_owner_id_id_key unique (owner_id, id),
  constraint parking_lot_project_fk foreign key (owner_id, project_id)
    references public.projects (owner_id, id) on delete cascade
);

alter table public.parking_lot enable row level security;
create policy parking_lot_select_own on public.parking_lot for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy parking_lot_insert_own on public.parking_lot for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy parking_lot_update_own on public.parking_lot for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy parking_lot_delete_own on public.parking_lot for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.parking_lot to authenticated;
