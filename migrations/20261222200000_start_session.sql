-- starting a session from one of the person's devices
--
-- A device signs a request naming a PC, one of the folders that PC offers (by id) and the person's
-- words. This database relays it to that PC and keeps the PC's answer. It cannot make such a
-- request itself (the device's key never leaves the device), and the PC checks every one against
-- keys its owner trusted. The words are readable here until the PC has answered, and are then
-- erased.
--
--   1. start_requests: the signed request while it waits, then only how it ended.
--   2. folder_lists: the folders a PC offers, sealed (encrypted) for the person's trusted devices.
--      This database can read neither a folder's name nor its path.
--
-- Forward only; see the first migration for the rules every file follows.

create table public.start_requests (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  request_id    uuid not null,
  pc_device_id  uuid not null,
  device_id     uuid not null,
  signed        jsonb,
  status        text not null default 'queued' check (status in ('queued', 'taken', 'started', 'refused', 'withdrawn', 'expired')),
  reason        text check (reason is null or reason ~ '^[a-z_]{1,40}$'),
  session_id    uuid,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  settled_at    timestamptz,
  constraint start_requests_pkey primary key (owner_id, request_id),
  constraint start_requests_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint start_requests_device_fk foreign key (owner_id, device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint start_requests_signed_shape check (signed is null or (jsonb_typeof(signed) = 'object' and octet_length(signed::text) <= 30000))
);
create index start_requests_pc_idx on public.start_requests (owner_id, pc_device_id, status);
create index start_requests_device_idx on public.start_requests (owner_id, device_id);
create index start_requests_age_idx on public.start_requests (created_at);

create table public.folder_lists (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  pc_device_id  uuid not null,
  sealed        jsonb not null,
  uploaded_at   timestamptz not null default now(),
  constraint folder_lists_pkey primary key (owner_id, pc_device_id),
  constraint folder_lists_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint folder_lists_sealed_shape check (
    jsonb_typeof(sealed) = 'object'
    and char_length(sealed ->> 'ct') between 1 and 40000
    and octet_length(sealed::text) <= 60000
  )
);

alter table public.start_requests enable row level security;
create policy start_requests_select_own on public.start_requests for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy start_requests_insert_own on public.start_requests for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy start_requests_update_own on public.start_requests for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy start_requests_delete_own on public.start_requests for delete to authenticated
  using ((select auth.uid()) = owner_id);

alter table public.folder_lists enable row level security;
create policy folder_lists_select_own on public.folder_lists for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy folder_lists_insert_own on public.folder_lists for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy folder_lists_update_own on public.folder_lists for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy folder_lists_delete_own on public.folder_lists for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grants: both are relayed by the API only.

-- A request is news to the PC and its answer is news to the device; a PC taking it is neither.
create trigger start_requests_mark_ins after insert on public.start_requests
  for each row execute function public.bump_account_mark();
create trigger start_requests_mark_upd after update on public.start_requests
  for each row when (new.status in ('started', 'refused') and old.status is distinct from new.status)
  execute function public.bump_account_mark();
create trigger folder_lists_mark after insert or update or delete on public.folder_lists
  for each row execute function public.bump_account_mark();
