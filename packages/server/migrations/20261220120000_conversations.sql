-- reading a session's conversation from a phone
--
-- A person's phone can read the conversation of a coding session that runs on one of their PCs. The
-- PC reads the transcript, seals it (encrypts it) for the person's own trusted devices, and uploads
-- it; this database only ever holds sealed text that it cannot read. Three changes:
--
--   1. devices.reading_key_*: a phone's public "reading key" (the key a PC seals for) and the
--      statement signature by which the phone vouches for it. The API checks that signature before
--      it stores anything; a PC checks it again against the signing key it trusts. The reading key is
--      public, so a signed-in browser may read these columns along with the rest of the device row.
--   2. conversation_requests: a phone asked for a session's conversation and the PC has not answered
--      yet. One live request per session.
--   3. conversation_pages: sealed pages the PC uploaded, kept for a short while and a few at a time.
--
-- The two new tables point at the PC (and the account), not at the session. A PC's sync rewrites
-- that PC's rows in "sessions" (rows it no longer lists are deleted and the rest are updated), so a
-- key to "sessions" with ON DELETE CASCADE could wipe a page the moment its session was dropped from
-- one sync and listed again in the next. They go when the PC or the account goes; pages and
-- requests for sessions that no longer exist are cleared by the housekeeping in src/data/maintenance.ts.
--
-- Forward only; see the first migration for the rules every file follows.

alter table public.devices
  add column reading_key_jwk       jsonb check (reading_key_jwk is null or octet_length(reading_key_jwk::text) <= 1024),
  add column reading_key_issued_at timestamptz,
  add column reading_key_sig       text check (reading_key_sig is null or char_length(reading_key_sig) between 1 and 200),
  -- All three or none, and only a phone has one.
  add constraint devices_reading_key_complete check (
    (reading_key_jwk is null) = (reading_key_issued_at is null) and (reading_key_jwk is null) = (reading_key_sig is null)
  ),
  add constraint devices_reading_key_phone_only check (reading_key_jwk is null or kind = 'phone');

-- A new or replaced reading key is something every PC on the account wants to hear about. The
-- bookkeeping triggers in the account_marks migration do not watch these columns.
create trigger devices_mark_reading_key after update on public.devices
  for each row when (old.reading_key_sig is distinct from new.reading_key_sig)
  execute function public.bump_account_mark();

---------------------------------------------------------------------------------------------------
-- conversation_requests: a phone asked for a conversation, and the PC has not answered yet.
-- `before` null means the newest page; a number means the page that ends just before that turn.
---------------------------------------------------------------------------------------------------
create table public.conversation_requests (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  pc_device_id  uuid not null,
  session_id    uuid not null,
  before        integer check (before is null or before between 0 and 1000000),
  requested_at  timestamptz not null default now(),
  constraint conversation_requests_pkey primary key (owner_id, session_id),
  constraint conversation_requests_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade
);
create index conversation_requests_pc_idx on public.conversation_requests (owner_id, pc_device_id, requested_at);
create index conversation_requests_age_idx on public.conversation_requests (requested_at);

alter table public.conversation_requests enable row level security;
create policy conversation_requests_select_own on public.conversation_requests for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy conversation_requests_insert_own on public.conversation_requests for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy conversation_requests_update_own on public.conversation_requests for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy conversation_requests_delete_own on public.conversation_requests for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grant: a browser reads and asks through the API, never from the table.

---------------------------------------------------------------------------------------------------
-- conversation_pages: one sealed page of a conversation. `first` is the index of its first turn and
-- `total` how many turns the conversation had when it was sealed. `sealed` is the sealed text exactly
-- as the PC made it (core's Sealed); its ct member is at most 200,000 base64url characters, and the
-- whole object a little more for the wrapped keys.
---------------------------------------------------------------------------------------------------
create table public.conversation_pages (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  pc_device_id  uuid not null,
  session_id    uuid not null,
  first         integer not null,
  total         integer not null,
  sealed        jsonb not null,
  uploaded_at   timestamptz not null default now(),
  constraint conversation_pages_pkey primary key (owner_id, session_id, first),
  constraint conversation_pages_pc_fk foreign key (owner_id, pc_device_id)
    references public.devices (owner_id, id) on delete cascade,
  constraint conversation_pages_range check (first >= 0 and first <= total and total <= 1000000),
  constraint conversation_pages_sealed_shape check (
    jsonb_typeof(sealed) = 'object'
    and char_length(sealed ->> 'ct') between 1 and 200000
    and octet_length(sealed::text) <= 215000
  )
);
create index conversation_pages_pc_idx on public.conversation_pages (owner_id, pc_device_id);
create index conversation_pages_age_idx on public.conversation_pages (uploaded_at);

alter table public.conversation_pages enable row level security;
create policy conversation_pages_select_own on public.conversation_pages for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy conversation_pages_insert_own on public.conversation_pages for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy conversation_pages_update_own on public.conversation_pages for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy conversation_pages_delete_own on public.conversation_pages for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grant: sealed pages are relayed by the API only.

-- A request is news to the PC, and a page is news to the phone: both raise the account's counter,
-- which both of them watch. Taking a request away (the PC answered it, or it went stale) and
-- clearing old pages are not news.
create trigger conversation_requests_mark after insert or update on public.conversation_requests
  for each row execute function public.bump_account_mark();
create trigger conversation_pages_mark after insert or update on public.conversation_pages
  for each row execute function public.bump_account_mark();
