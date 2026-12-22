-- attention model: unread results, failures, read marks from a phone, per-phone push preferences
--
-- Until now a session was one of working, needs you, or idle, and "finished but not read" was
-- invented on the phone from a made-up wait. This migration gives a session real fields for it.
-- All of them are written by the PC's sync, except the pending-mark columns, which the app's own
-- API writes when a phone says "mark read" or "mark unread" (the PC is told on its next sync).
-- A PC program from before this migration sends none of the new fields; `reports_unread` stays
-- false for its sessions and the phone treats them the old way.
--
-- No new table: sessions already has row level security, and "authenticated" keeps SELECT only.
-- Forward only; see the first migration for the rules every file follows.

alter table public.sessions
  add column reports_unread boolean not null default false,
  add column finished_at timestamptz,
  add column unread_since timestamptz,
  add column failed boolean not null default false,
  add column ran_seconds integer check (ran_seconds is null or ran_seconds >= 0),
  add column ready boolean not null default false,
  -- One entry per push already sent: '<device id>|<event key>'. Keeps "one push per event" per phone.
  add column pushed text[] not null default '{}',
  -- A phone's request to mark the latest finish read or unread, waiting for the PC to collect it.
  add column mark_id uuid,
  add column mark_action text check (mark_action is null or mark_action in ('read', 'unread')),
  add column mark_finished_at timestamptz,
  add column mark_requested_at timestamptz,
  add column mark_delivered_at timestamptz;

-- Showing something different to a page: a finish, a read, a failure.
create trigger sessions_attention_mark_upd after update on public.sessions
  for each row when ((old.finished_at, old.unread_since, old.failed, old.ready, old.reports_unread, old.ran_seconds, old.mark_id)
    is distinct from (new.finished_at, new.unread_since, new.failed, new.ready, new.reports_unread, new.ran_seconds, new.mark_id))
  execute function public.bump_account_mark();

-- Per-phone push preferences (levels, quiet hours, muted and watched sessions): plain settings,
-- never anything a PC receives.
alter table public.devices add column notify_prefs jsonb not null default '{}'::jsonb;
