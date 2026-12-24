-- AI chat tabs reported by the DashLamp browser extension itself
--
-- The extension reads nothing but whether a reply is being written and the tab's title, and sends
-- that with the person's own sign-in to POST /api/v1/me/browser-tabs. These rows are not sessions
-- of a PC (there is no PC in this path), so they have a table of their own: one row per open chat
-- tab per browser. Each upload replaces that browser's rows. Nothing in here ever goes to a PC.
--
-- Forward only; see the first migration for the rules every file follows.

create table public.browser_tabs (
  owner_id      text not null default auth.uid() references auth."user"(id) on delete cascade,
  -- Random, made by the extension when it is first used. One per installed copy of the extension.
  browser_id    uuid not null,
  -- Random, one per tab for as long as the tab is open. The phone's session id for the row.
  tab_id        uuid not null,
  browser_name  text not null check (char_length(browser_name) between 1 and 20),
  device_name   text not null check (char_length(device_name) between 1 and 40),
  site          text not null check (char_length(site) between 1 and 24),
  title         text not null check (char_length(title) <= 100),                     -- CAPS.title
  state         text not null check (state in ('ready', 'working', 'finished')),
  state_since   timestamptz not null,
  finished_at   timestamptz,
  ran_seconds   integer check (ran_seconds is null or ran_seconds >= 0),
  -- The tab has been looked at in the browser since it finished.
  seen          boolean not null default false,
  -- A finish nobody has looked at, in the browser or on the phone.
  unread        boolean not null default false,
  updated_at    timestamptz not null,
  synced_at     timestamptz not null,
  constraint browser_tabs_pkey primary key (owner_id, browser_id, tab_id),
  constraint browser_tabs_owner_tab_key unique (owner_id, tab_id)
);

alter table public.browser_tabs enable row level security;
create policy browser_tabs_select_own on public.browser_tabs for select to authenticated
  using ((select auth.uid()) = owner_id);
create policy browser_tabs_insert_own on public.browser_tabs for insert to authenticated
  with check ((select auth.uid()) = owner_id);
create policy browser_tabs_update_own on public.browser_tabs for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy browser_tabs_delete_own on public.browser_tabs for delete to authenticated
  using ((select auth.uid()) = owner_id);
grant select on public.browser_tabs to authenticated;

-- The account change counter moves when a row appears, goes, or shows something different. A
-- heartbeat that only moves synced_at does not count.
create trigger browser_tabs_mark_ins after insert on public.browser_tabs
  for each row execute function public.bump_account_mark();
create trigger browser_tabs_mark_del after delete on public.browser_tabs
  for each row execute function public.bump_account_mark();
create trigger browser_tabs_mark_upd after update on public.browser_tabs
  for each row when ((old.title, old.state, old.site, old.browser_name, old.device_name, old.finished_at, old.unread)
    is distinct from (new.title, new.state, new.site, new.browser_name, new.device_name, new.finished_at, new.unread))
  execute function public.bump_account_mark();
