-- asking a PC to end a session, or to show its code
--
-- A device signs a small request: end a session that was started from a device, or show this PC's
-- code on its own screen. This database relays it to that PC and keeps the PC's answer. It cannot
-- make such a request itself (the device's key never leaves the device), the PC checks every one
-- against keys its owner trusted, and no request names a process.
--
--   1. sessions.can_end: the PC says this session was started from a device and is still running.
--   2. pc_asks: the signed request while it waits, then only how it ended.
--
-- Forward only; see the first migration for the rules every file follows.

alter table public.sessions add column can_end boolean not null default false;

create table public.pc_asks (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  request_id    uuid not null,
  pc_device_id  uuid not null,
  device_id     uuid not null,
  kind          text not null check (kind in ('end', 'show_code')),
  signed        jsonb,
  status        text not null default 'queued' check (status in ('queued', 'taken', 'done', 'refused', 'expired')),
  reason        text check (reason is null or reason ~ '^[a-z_]{1,40}$'),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  settled_at    timestamptz,
  constraint pc_asks_pkey primary key (owner_id, request_id),
  constraint pc_asks_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint pc_asks_device_fk foreign key (owner_id, device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint pc_asks_signed_shape check (signed is null or (jsonb_typeof(signed) = 'object' and octet_length(signed::text) <= 4000))
);
create index pc_asks_pc_idx on public.pc_asks (owner_id, pc_device_id, status);
create index pc_asks_device_idx on public.pc_asks (owner_id, device_id);
create index pc_asks_age_idx on public.pc_asks (created_at);

alter table public.pc_asks enable row level security;
create policy pc_asks_select_own on public.pc_asks for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy pc_asks_insert_own on public.pc_asks for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy pc_asks_update_own on public.pc_asks for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy pc_asks_delete_own on public.pc_asks for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grants: relayed by the API only.

create trigger pc_asks_mark_ins after insert on public.pc_asks
  for each row execute function public.bump_account_mark();
create trigger pc_asks_mark_upd after update on public.pc_asks
  for each row when (new.status in ('done', 'refused') and old.status is distinct from new.status)
  execute function public.bump_account_mark();
