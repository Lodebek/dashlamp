/**
 * AI chat tabs, as the browser extension reports them. Owner-scoped: ownerId is always $1.
 * The server's clock decides every time kept here; the extension only says how long ago a tab
 * entered its state, so a browser with a wrong clock cannot put a row in the future or the past.
 */
import type { Queryable } from '../db/types.js';
import { ep, num, numOrNull } from './shared.js';

/** A browser that has not reported for this long is taken to be closed: its rows are no longer shown. */
export const BROWSER_TAB_KEEP_SECONDS = 2 * 3600;
/** Most browsers (installed copies of the extension) one account keeps rows for. */
export const MAX_BROWSERS_PER_ACCOUNT = 10;

export type BrowserTabState = 'ready' | 'working' | 'finished';

export interface BrowserTabWrite {
  tab_id: string;
  site: string;
  title: string;
  state: BrowserTabState;
  state_seconds_ago: number;
  ran_seconds: number | null;
  seen: boolean;
}

/**
 * Replaces everything held for one browser with `tabs`: rows not in the list are deleted, the rest
 * are inserted or updated. A state that has not changed keeps the times it had, so a finish keeps
 * its identity from upload to upload (a phone's "read" holds for it). Call inside a transaction.
 */
export async function replaceBrowserTabs(
  ownerId: string,
  db: Queryable,
  browser: { id: string; name: string; device: string },
  tabs: readonly BrowserTabWrite[],
  now: number,
): Promise<void> {
  await db.query(
    `delete from public.browser_tabs
      where owner_id = $1 and browser_id = $2 and not (tab_id = any($3::uuid[]))`,
    [ownerId, browser.id, tabs.map((t) => t.tab_id)],
  );
  if (tabs.length === 0) return;
  // A new browser beyond the limit pushes out the one heard from longest ago.
  await db.query(
    `delete from public.browser_tabs
      where owner_id = $1 and browser_id in (
        select browser_id from public.browser_tabs
         where owner_id = $1 and browser_id <> $2
         group by browser_id order by max(synced_at) desc offset $3)`,
    [ownerId, browser.id, MAX_BROWSERS_PER_ACCOUNT - 1],
  );
  await db.query(
    `insert into public.browser_tabs as cur
       (owner_id, browser_id, tab_id, browser_name, device_name, site, title, state, state_since, finished_at,
        ran_seconds, seen, unread, updated_at, synced_at)
     select $1, $2, t.tab_id, $3, $4, t.site, t.title, t.state, to_timestamp($6 - t.state_seconds_ago),
            case when t.state = 'finished' then to_timestamp($6 - t.state_seconds_ago) end,
            case when t.state = 'finished' then t.ran_seconds end,
            t.seen, t.state = 'finished' and not t.seen, to_timestamp($6), to_timestamp($6)
       from jsonb_to_recordset($5::jsonb) as t(tab_id uuid, site text, title text, state text,
                                               state_seconds_ago integer, ran_seconds integer, seen boolean)
     on conflict (owner_id, browser_id, tab_id) do update
       set browser_name = excluded.browser_name, device_name = excluded.device_name, site = excluded.site,
           title = excluded.title, state = excluded.state, seen = excluded.seen, synced_at = excluded.synced_at,
           state_since = case when cur.state = excluded.state then cur.state_since else excluded.state_since end,
           finished_at = case when cur.state = excluded.state then cur.finished_at else excluded.finished_at end,
           ran_seconds = case when cur.state = excluded.state then cur.ran_seconds else excluded.ran_seconds end,
           -- A new finish is unread unless it was watched. After that, only looking at it in the browser
           -- (seen turning true) or a mark from the phone changes it.
           unread = case
             when cur.state <> excluded.state then excluded.unread
             when excluded.seen and not cur.seen then false
             else cur.unread end,
           updated_at = case when (cur.state, cur.title) is distinct from (excluded.state, excluded.title)
                             then excluded.updated_at else cur.updated_at end`,
    [ownerId, browser.id, browser.name, browser.device, JSON.stringify(tabs), now],
  );
}

export interface BrowserTabRow {
  browser_id: string;
  tab_id: string;
  browser_name: string;
  device_name: string;
  site: string;
  title: string;
  state: BrowserTabState;
  finished_at: number | null;
  ran_seconds: number | null;
  unread: boolean;
  updated_at: number;
  synced_at: number;
}

/** The tabs of browsers heard from recently. */
export async function listBrowserTabs(ownerId: string, db: Queryable, now: number): Promise<BrowserTabRow[]> {
  const { rows } = await db.query<BrowserTabRow>(
    `select browser_id, tab_id, browser_name, device_name, site, title, state, ${ep('finished_at')}, ran_seconds, unread,
            ${ep('updated_at')}, ${ep('synced_at')}
       from public.browser_tabs
      where owner_id = $1 and synced_at > to_timestamp($2)
      order by updated_at desc, tab_id`,
    [ownerId, now - BROWSER_TAB_KEEP_SECONDS],
  );
  return rows.map((r) => ({ ...r, finished_at: numOrNull(r.finished_at), updated_at: num(r.updated_at), synced_at: num(r.synced_at) }));
}

export type TabMarkResult = { ok: true; unread_since: number | null } | { ok: false; reason: 'not_found' | 'finish_moved_on' | 'not_markable' };

/** A phone marks a chat tab's finish read or unread. Kept here only: nothing is sent to any browser. */
export async function markBrowserTab(
  ownerId: string,
  db: Queryable,
  s: { tabId: string; finishedAt: number; read: boolean },
): Promise<TabMarkResult> {
  const { rows: found } = await db.query<{ state: string; finished_at: number | null }>(
    `select state, ${ep('finished_at')} from public.browser_tabs where owner_id = $1 and tab_id = $2`,
    [ownerId, s.tabId],
  );
  const row = found[0];
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.state !== 'finished' || row.finished_at === null) return { ok: false, reason: 'not_markable' };
  if (num(row.finished_at) !== s.finishedAt) return { ok: false, reason: 'finish_moved_on' };
  await db.query(`update public.browser_tabs set unread = not $3::boolean where owner_id = $1 and tab_id = $2`, [ownerId, s.tabId, s.read]);
  return { ok: true, unread_since: s.read ? null : s.finishedAt };
}

/** "Mark all read", for chat tabs. Returns how many. */
export async function markAllBrowserTabsRead(ownerId: string, db: Queryable): Promise<number> {
  const { rows } = await db.query<{ tab_id: string }>(
    `update public.browser_tabs set unread = false where owner_id = $1 and unread returning tab_id`,
    [ownerId],
  );
  return rows.length;
}
