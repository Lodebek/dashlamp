-- files a session made, opened from a phone
--
-- After a turn, the PC uploads a list of the files the turn made, sealed (encrypted) for the
-- person's trusted devices. A file's bytes are uploaded only when a device asks for it by the id
-- the PC gave it, as sealed chunks. This database holds no file name and no file byte it can read.
--
--   1. made_lists: the sealed list, one per session, replaced by each upload.
--   2. file_requests: a device asked for a file and its chunks have not all arrived.
--   3. file_chunks: the sealed chunks, kept an hour. The API caps how much one account may have
--      waiting.
--
-- Like the conversation tables, these point at the PC and the account, not at the session, and
-- rows of sessions that are gone are cleared by the housekeeping in src/data/maintenance.ts.
--
-- Forward only; see the first migration for the rules every file follows.

create table public.made_lists (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  pc_device_id  uuid not null,
  session_id    uuid not null,
  sealed        jsonb not null,
  uploaded_at   timestamptz not null default now(),
  constraint made_lists_pkey primary key (owner_id, session_id),
  constraint made_lists_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint made_lists_sealed_shape check (
    jsonb_typeof(sealed) = 'object'
    and char_length(sealed ->> 'ct') between 1 and 200000
    and octet_length(sealed::text) <= 215000
  )
);
create index made_lists_pc_idx on public.made_lists (owner_id, pc_device_id);
create index made_lists_age_idx on public.made_lists (uploaded_at);

create table public.file_requests (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  pc_device_id  uuid not null,
  session_id    uuid not null,
  file_id       uuid not null,
  requested_at  timestamptz not null default now(),
  -- Moved on by each chunk that arrives, so a long upload is not taken for an abandoned one.
  active_at     timestamptz not null default now(),
  -- Why it will not be answered, once known.
  refused       text check (refused is null or refused in ('too_much_waiting', 'gone')),
  constraint file_requests_pkey primary key (owner_id, session_id, file_id),
  constraint file_requests_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade
);
create index file_requests_pc_idx on public.file_requests (owner_id, pc_device_id, requested_at);
create index file_requests_age_idx on public.file_requests (active_at);

create table public.file_chunks (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  pc_device_id  uuid not null,
  session_id    uuid not null,
  file_id       uuid not null,
  part          integer not null,
  parts         integer not null,
  size          integer not null,
  sealed        jsonb not null,
  bytes         integer not null,
  uploaded_at   timestamptz not null default now(),
  constraint file_chunks_pkey primary key (owner_id, session_id, file_id, part),
  constraint file_chunks_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint file_chunks_range check (part >= 0 and part < parts and parts <= 64 and size between 1 and 10485760 and bytes >= 0),
  constraint file_chunks_sealed_shape check (jsonb_typeof(sealed) = 'object' and octet_length(sealed::text) <= 786432)
);
create index file_chunks_pc_idx on public.file_chunks (owner_id, pc_device_id);
create index file_chunks_age_idx on public.file_chunks (uploaded_at);

alter table public.made_lists enable row level security;
create policy made_lists_select_own on public.made_lists for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy made_lists_insert_own on public.made_lists for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy made_lists_update_own on public.made_lists for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy made_lists_delete_own on public.made_lists for delete to authenticated
  using ((select auth.uid()) = owner_id);

alter table public.file_requests enable row level security;
create policy file_requests_select_own on public.file_requests for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy file_requests_insert_own on public.file_requests for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy file_requests_update_own on public.file_requests for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy file_requests_delete_own on public.file_requests for delete to authenticated
  using ((select auth.uid()) = owner_id);

alter table public.file_chunks enable row level security;
create policy file_chunks_select_own on public.file_chunks for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy file_chunks_insert_own on public.file_chunks for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy file_chunks_update_own on public.file_chunks for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy file_chunks_delete_own on public.file_chunks for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grants: the sealed list, requests and chunks are relayed by the API only.

-- A request is news to the PC, and a list is news to the phone. Chunks are not counted: the device
-- that asked is already looking, and counting each would make the PC check in for each.
create trigger file_requests_mark after insert or update of requested_at on public.file_requests
  for each row execute function public.bump_account_mark();
create trigger made_lists_mark after insert or update on public.made_lists
  for each row execute function public.bump_account_mark();
