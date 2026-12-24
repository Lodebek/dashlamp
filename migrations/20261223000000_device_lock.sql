-- fingerprint or face unlock (and Windows Hello)
--
-- A device may register a passkey and lock itself behind it. This database holds the passkey's
-- PUBLIC half, when the device was last unlocked and last used, and the statement the device signed
-- about it, which is passed to the person's PCs so they can check unlock proofs themselves. It can
-- make no unlock of its own: the passkey's private half never leaves the device.
--
--   1. device_locks: one per locked device (kept, turned off, so a PC learns that it was).
--   2. lock_sessions: which sign-in sessions belong to a locked device's browser.
--   3. lock_nonces: one-time challenges the server gave out.
--   4. Two more reasons a PC may give for refusing a reply, and room for the proof beside what
--      was signed.
--
-- Forward only; see the first migration for the rules every file follows.

create table public.device_locks (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  device_id     uuid not null,
  enabled       boolean not null default true,
  credential_id text not null check (char_length(credential_id) <= 1400),
  public_key    text not null check (char_length(public_key) <= 1200),
  alg           integer not null check (alg in (-7, -257)),
  rp_id         text not null check (char_length(rp_id) <= 253),
  origin        text not null check (char_length(origin) <= 300),
  sign_count    bigint not null default 0,
  notice        jsonb not null check (jsonb_typeof(notice) = 'object' and octet_length(notice::text) <= 8000),
  changed_at    bigint not null,
  idle_seconds  integer not null default 300 check (idle_seconds in (300, 600, 900)),
  cookie_hash   text check (cookie_hash is null or cookie_hash ~ '^[0-9a-f]{64}$'),
  unlocked_at   timestamptz,
  used_at       timestamptz,
  locked_at     timestamptz,
  updated_at    timestamptz not null default now(),
  constraint device_locks_pkey primary key (owner_id, device_id),
  constraint device_locks_device_fk foreign key (owner_id, device_id)
    references public.devices (owner_id, id) on delete cascade
);
create index device_locks_cookie_idx on public.device_locks (owner_id, cookie_hash);

create table public.lock_sessions (
  owner_id     text not null default auth.uid() references auth."user"(id) on delete cascade,
  session_hash text not null check (session_hash ~ '^[0-9a-f]{64}$'),
  device_id    uuid not null,
  created_at   timestamptz not null default now(),
  constraint lock_sessions_pkey primary key (owner_id, session_hash),
  constraint lock_sessions_lock_fk foreign key (owner_id, device_id)
    references public.device_locks (owner_id, device_id) on delete cascade
);
create index lock_sessions_device_idx on public.lock_sessions (owner_id, device_id);

create table public.lock_nonces (
  owner_id   text not null default auth.uid() references auth."user"(id) on delete cascade,
  nonce      text not null check (char_length(nonce) <= 100),
  expires_at timestamptz not null,
  constraint lock_nonces_pkey primary key (owner_id, nonce)
);
create index lock_nonces_age_idx on public.lock_nonces (expires_at);

alter table public.device_locks enable row level security;
create policy device_locks_select_own on public.device_locks for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy device_locks_insert_own on public.device_locks for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy device_locks_update_own on public.device_locks for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy device_locks_delete_own on public.device_locks for delete to authenticated
  using ((select auth.uid()) = owner_id);

alter table public.lock_sessions enable row level security;
create policy lock_sessions_select_own on public.lock_sessions for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy lock_sessions_insert_own on public.lock_sessions for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy lock_sessions_update_own on public.lock_sessions for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy lock_sessions_delete_own on public.lock_sessions for delete to authenticated
  using ((select auth.uid()) = owner_id);

alter table public.lock_nonces enable row level security;
create policy lock_nonces_select_own on public.lock_nonces for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy lock_nonces_insert_own on public.lock_nonces for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy lock_nonces_update_own on public.lock_nonces for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy lock_nonces_delete_own on public.lock_nonces for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grants: the API only.

-- A change of lock is something the person's PCs should hear about soon.
create trigger device_locks_mark_ins after insert on public.device_locks
  for each row execute function public.bump_account_mark();
create trigger device_locks_mark_upd after update on public.device_locks
  for each row when (old.notice is distinct from new.notice)
  execute function public.bump_account_mark();

alter table public.pending_replies drop constraint pending_replies_reason_check;
alter table public.pending_replies add constraint pending_replies_reason_check check (reason is null or reason in (
  'malformed', 'unsupported_version', 'unknown_device', 'revoked_device', 'bad_signature',
  'replayed', 'not_yet_valid', 'expired', 'lifetime_too_long', 'wrong_pc', 'no_such_wait',
  'display_mismatch', 'action_not_allowed_for_wait', 'incomplete_request', 'payload_invalid',
  'not_unlocked', 'not_confirmed'));

alter table public.start_requests drop constraint start_requests_signed_shape;
alter table public.start_requests add constraint start_requests_signed_shape
  check (signed is null or (jsonb_typeof(signed) = 'object' and octet_length(signed::text) <= 40000));

alter table public.pc_asks drop constraint pc_asks_signed_shape;
alter table public.pc_asks add constraint pc_asks_signed_shape
  check (signed is null or (jsonb_typeof(signed) = 'object' and octet_length(signed::text) <= 12000));
