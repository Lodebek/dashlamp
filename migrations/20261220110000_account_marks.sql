-- account change counter
--
-- The hosted database sleeps after five minutes without a request, and is only paid for while it
-- is awake. A PC or an open page that asks it "anything new?" every few seconds keeps it awake all
-- month. This migration gives each account one whole number that goes up whenever something
-- changes that a PC or a page would want to know about. The web app serves that number from its
-- own cache (GET /api/v1/mark/<key>), so the asking no longer reaches the database; a real request
-- is made only when the number has moved.
--
-- The triggers below are the single place that decides what counts as a change. Bookkeeping
-- columns are left out on purpose: devices.last_seen_at, sessions.synced_at, sessions.updated_at,
-- sessions.last_event_seq, waits.notified_at and api_tokens.last_used_at change on every contact,
-- and a counter that moved for those would make two PCs on one account wake each other for ever.
--
-- Forward only; see the first migration for the rules every file follows.

create table public.account_marks (
  owner_id    text primary key default auth.uid() references auth."user"(id) on delete cascade,
  mark        bigint not null default 1 check (mark >= 0),
  updated_at  timestamptz not null default now(),
  -- When a page last asked the account's PCs to check in (a "knock"). A PC no longer checks in on
  -- a timer, because that alone kept the database awake; it checks in when the counter moves. So
  -- a page that finds a PC's last check-in old raises the counter and notes the time here, and a
  -- PC that has not checked in since then is the one being waited for. See src/reach.ts.
  knocked_at  timestamptz
);

alter table public.account_marks enable row level security;
create policy account_marks_select_own on public.account_marks for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy account_marks_insert_own on public.account_marks for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy account_marks_update_own on public.account_marks for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy account_marks_delete_own on public.account_marks for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grant: a browser reads the counter through /api/v1/mark/<key>, never from the table. The
-- triggers below run as whoever made the change, which is the app's own API (every write goes
-- through it; "authenticated" has SELECT only on the tables they watch). If a later migration ever
-- grants "authenticated" a write on one of those tables, it must grant INSERT and UPDATE here too.

create function public.bump_account_mark() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    -- Never insert here: when an account is deleted, its rows go by cascade, and a new counter row
    -- for an account that is on its way out would stop the deletion.
    update public.account_marks set mark = mark + 1, updated_at = now() where owner_id = old.owner_id;
  elsif new.owner_id is not null then
    insert into public.account_marks (owner_id, mark) values (new.owner_id, 1)
    on conflict (owner_id) do update set mark = public.account_marks.mark + 1, updated_at = now();
  end if;
  return null;
end
$$;

-- devices: added, removed, renamed, revoked, re-keyed, or away/back.
create trigger devices_mark_ins after insert on public.devices
  for each row execute function public.bump_account_mark();
create trigger devices_mark_del after delete on public.devices
  for each row execute function public.bump_account_mark();
create trigger devices_mark_upd after update on public.devices
  for each row when ((old.name, old.platform, old.away, old.revoked_at, old.fingerprint)
    is distinct from (new.name, new.platform, new.away, new.revoked_at, new.fingerprint))
  execute function public.bump_account_mark();

-- sessions: listed, gone, or showing something different.
create trigger sessions_mark_ins after insert on public.sessions
  for each row execute function public.bump_account_mark();
create trigger sessions_mark_del after delete on public.sessions
  for each row execute function public.bump_account_mark();
create trigger sessions_mark_upd after update on public.sessions
  for each row when ((old.title, old.status, old.current_task, old.project_id, old.adapter)
    is distinct from (new.title, new.status, new.current_task, new.project_id, new.adapter))
  execute function public.bump_account_mark();

-- waits: opened, closed, or showing something different. Old closed waits being cleared away is
-- not news.
create trigger waits_mark_ins after insert on public.waits
  for each row execute function public.bump_account_mark();
create trigger waits_mark_upd after update on public.waits
  for each row when ((old.closed_at, old.answerable, old.kind, old.assistant_excerpt, old.detail_json, old.redactions, old.incomplete)
    is distinct from (new.closed_at, new.answerable, new.kind, new.assistant_excerpt, new.detail_json, new.redactions, new.incomplete))
  execute function public.bump_account_mark();

-- replies: sent, or their outcome changed.
create trigger pending_replies_mark_ins after insert on public.pending_replies
  for each row execute function public.bump_account_mark();
create trigger pending_replies_mark_upd after update on public.pending_replies
  for each row when ((old.status, old.reason) is distinct from (new.status, new.reason))
  execute function public.bump_account_mark();

-- rules, decisions and parked ideas: any change.
create trigger standing_rules_mark after insert or update or delete on public.standing_rules
  for each row execute function public.bump_account_mark();
create trigger decisions_mark after insert or update or delete on public.decisions
  for each row execute function public.bump_account_mark();
create trigger decision_events_mark after insert on public.decision_events
  for each row execute function public.bump_account_mark();
create trigger parking_lot_mark after insert or update or delete on public.parking_lot
  for each row execute function public.bump_account_mark();
