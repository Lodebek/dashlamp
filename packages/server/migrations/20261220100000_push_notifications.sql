-- push notifications
--
-- A phone or tablet can ask to be told, by a Web Push notification, when a session on one of its
-- owner's PCs starts waiting while that PC reports "away". Two changes:
--
--   1. push_subscriptions: where to send them, one row per phone or tablet. The address is the one
--      the browser's push service gave; the API stores it only if it is https on a known push
--      service's host, and checks that again before every send. p256dh and auth_secret are the two
--      public values the browser made so that messages can be encrypted to it. A browser has no use
--      for any of this, so "authenticated" gets no grant on the table at all.
--   2. waits.notified_at: when the phones were told about a wait, so that no wait is announced
--      twice. Set once; never cleared.
--
-- Forward only; see the first migration for the rules every file follows.

create table public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  owner_id     text not null default auth.uid() references auth."user"(id) on delete cascade,
  device_id    uuid not null,
  endpoint     text not null check (char_length(endpoint) between 12 and 2000),
  p256dh       text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth_secret  text not null check (auth_secret ~ '^[A-Za-z0-9_-]{22}$'),
  created_at   timestamptz not null default now(),
  constraint push_subscriptions_owner_id_id_key unique (owner_id, id),
  -- One address per phone: turning notifications on again replaces the old address.
  constraint push_subscriptions_one_per_device unique (owner_id, device_id),
  -- One owner per address: a browser that moves to another account must turn notifications on again.
  constraint push_subscriptions_endpoint_key unique (endpoint),
  constraint push_subscriptions_device_fk foreign key (owner_id, device_id)
    references public.devices (owner_id, id) on delete cascade
);

alter table public.push_subscriptions enable row level security;
create policy push_subscriptions_select_own on public.push_subscriptions for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy push_subscriptions_insert_own on public.push_subscriptions for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy push_subscriptions_update_own on public.push_subscriptions for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy push_subscriptions_delete_own on public.push_subscriptions for delete to authenticated
  using ((select auth.uid()) = owner_id);
-- No grant: nothing in this table is useful to a browser.

alter table public.waits add column notified_at timestamptz;
