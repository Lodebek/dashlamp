-- adding files to a session from one of the person's devices
--
-- A PC publishes the public halves of its own two keys. A device seals the files it adds, and the
-- signed message naming them, to those keys. This database relays the sealed bytes to the PC and
-- keeps the PC's answer. It can read neither a file's name nor a byte of it.
--
--   1. devices.pc_keys: a PC's two public keys. Carrying them proves nothing: a device uses them
--      only after its person has compared their code with the one the PC shows.
--   2. conversation_pages.pc_signature, made_lists.pc_signature: the PC's signature over what it
--      uploaded, checked by the device.
--   3. drop_requests: one send. drop_chunks: its sealed pieces, deleted as soon as the PC says it
--      has the files, and after an hour regardless.
--
-- Forward only; see the first migration for the rules every file follows.

alter table public.devices add column pc_keys jsonb
  constraint devices_pc_keys_shape check (pc_keys is null or (jsonb_typeof(pc_keys) = 'object' and octet_length(pc_keys::text) <= 2000));
create trigger devices_pc_keys_mark after update of pc_keys on public.devices
  for each row when (old.pc_keys is distinct from new.pc_keys)
  execute function public.bump_account_mark();

alter table public.conversation_pages add column pc_signature text
  constraint conversation_pages_signature_shape check (pc_signature is null or char_length(pc_signature) <= 200);
alter table public.made_lists add column pc_signature text
  constraint made_lists_signature_shape check (pc_signature is null or char_length(pc_signature) <= 200);

create table public.drop_requests (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  request_id    uuid not null,
  pc_device_id  uuid not null,
  session_id    uuid not null,
  -- The size of each file, in order. Names are inside the sealed message only.
  sizes         jsonb not null,
  sealed        jsonb,
  status        text not null default 'uploading' check (status in ('uploading', 'ready', 'taken', 'added', 'refused', 'withdrawn')),
  reason        text check (reason is null or reason ~ '^[a-z_]{1,40}$'),
  file_index    integer,
  held          boolean not null default false,
  created_at    timestamptz not null default now(),
  constraint drop_requests_pkey primary key (owner_id, request_id),
  constraint drop_requests_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint drop_requests_sizes_shape check (jsonb_typeof(sizes) = 'array' and octet_length(sizes::text) <= 400),
  constraint drop_requests_sealed_shape check (sealed is null or (jsonb_typeof(sealed) = 'object' and octet_length(sealed::text) <= 215000))
);
create index drop_requests_pc_idx on public.drop_requests (owner_id, pc_device_id, status);
create index drop_requests_age_idx on public.drop_requests (created_at);

create table public.drop_chunks (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  request_id    uuid not null,
  file          integer not null,
  part          integer not null,
  sealed        jsonb not null,
  bytes         integer not null,
  uploaded_at   timestamptz not null default now(),
  constraint drop_chunks_pkey primary key (owner_id, request_id, file, part),
  constraint drop_chunks_request_fk foreign key (owner_id, request_id)
    references public.drop_requests (owner_id, request_id) on delete cascade,
  constraint drop_chunks_range check (file between 0 and 19 and part >= 0 and part < 64 and bytes >= 0),
  constraint drop_chunks_sealed_shape check (jsonb_typeof(sealed) = 'object' and octet_length(sealed::text) <= 786432)
);
create index drop_chunks_age_idx on public.drop_chunks (uploaded_at);

alter table public.drop_requests enable row level security;
create policy drop_requests_select_own on public.drop_requests for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy drop_requests_insert_own on public.drop_requests for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy drop_requests_update_own on public.drop_requests for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy drop_requests_delete_own on public.drop_requests for delete to authenticated
  using ((select auth.uid()) = owner_id);

alter table public.drop_chunks enable row level security;
create policy drop_chunks_select_own on public.drop_chunks for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy drop_chunks_insert_own on public.drop_chunks for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy drop_chunks_update_own on public.drop_chunks for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy drop_chunks_delete_own on public.drop_chunks for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grants: both are relayed by the API only.

-- A send that is complete is news to the PC and its answer is news to the device.
create trigger drop_requests_mark after update on public.drop_requests
  for each row when (new.status in ('ready', 'added', 'refused') and old.status is distinct from new.status)
  execute function public.bump_account_mark();
