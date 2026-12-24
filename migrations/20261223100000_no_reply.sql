-- why a session cannot be answered from a device
--
-- The PC knows the one reason (not connected, ended, idle too long, hooks too old, ...), so it sends
-- it and the page shows one sentence. Null: it can be answered, or the PC program is from before this.
--
-- Forward only; see the first migration for the rules every file follows.

alter table public.sessions add column no_reply text check (no_reply is null or no_reply ~ '^[a-z_]{1,30}$');

create trigger sessions_no_reply_mark_upd after update on public.sessions
  for each row when (old.no_reply is distinct from new.no_reply)
  execute function public.bump_account_mark();
