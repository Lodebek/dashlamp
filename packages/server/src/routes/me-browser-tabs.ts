/**
 * The browser extension reports the person's AI chat tabs: state and title, never page content.
 *
 * POST /api/v1/me/browser-tabs
 *   { browser_id, browser_name, device_name,
 *     tabs: [{ tab_id, site, state, title, state_seconds_ago, ran_seconds?, seen }] }
 *
 * The list is everything that browser shows right now; an empty list removes its rows. It is the
 * signed-in person's own write, judged like every other: the owner comes from the sign-in, unknown
 * fields are refused, sizes and counts are capped, the title is cleaned and scrubbed again here
 * (the extension already did), and each account is rate limited. Like everything else in this
 * server it is data only: it reaches no PC and no session.
 */
import { CAPS, capText, sanitizeLine, scrub } from '@dashlamp/core';
import type { BrowserTabsResponse } from '../api-types.js';
import { requireUser } from '../auth/guards.js';
import type { Ctx } from '../context.js';
import { replaceBrowserTabs, type BrowserTabState, type BrowserTabWrite } from '../data/browser-tabs.js';
import { dbErrorInfo, SQLSTATE } from '../db/types.js';
import { readJsonBody } from '../http/body.js';
import { badRequest, conflict, tooManyRequests } from '../http/errors.js';
import { ok } from '../http/respond.js';
import { expectObject, optInt, reqArray, reqBool, reqInt, reqString, reqUuid } from '../http/validate.js';

export const MAX_BROWSER_TABS = 30;
/** Far above what 30 tabs need, far below the general limit. */
export const MAX_BROWSER_TABS_BODY_BYTES = 32 * 1024;
const MAX_AGE_SECONDS = 7 * 24 * 3600;
/** A site's name as shown: "Claude", "Meta AI". */
const SITE_NAME = /^[A-Za-z0-9][A-Za-z0-9 .-]{0,23}$/;
const STATES: ReadonlySet<string> = new Set<BrowserTabState>(['ready', 'working', 'finished']);

/** One line, secrets replaced, capped: the same order as core's own validators. */
function cleanTitle(raw: unknown): string {
  if (typeof raw !== 'string') throw badRequest('invalid_field', 'Field "title" must be text.');
  return capText(scrub(sanitizeLine(raw)).text, CAPS.title);
}

/** POST /api/v1/me/browser-tabs */
export async function meBrowserTabs(ctx: Ctx): Promise<Response> {
  const { svc } = ctx;
  const user = await requireUser(ctx);
  const wait = svc.limits.browserTabs.take(user.userId);
  if (wait) throw tooManyRequests(wait);
  const body = expectObject(await readJsonBody(ctx.request, Math.min(MAX_BROWSER_TABS_BODY_BYTES, svc.config.maxBodyBytes)), [
    'browser_id',
    'browser_name',
    'device_name',
    'tabs',
  ]);
  const browser = {
    id: reqUuid(body, 'browser_id'),
    name: reqString(body, 'browser_name', { max: 20 }),
    device: reqString(body, 'device_name', { max: 40 }),
  };
  const ids = new Set<string>();
  const tabs: BrowserTabWrite[] = reqArray(body, 'tabs', MAX_BROWSER_TABS).map((raw, i) => {
    const t = expectObject(raw, ['tab_id', 'site', 'state', 'title', 'state_seconds_ago', 'ran_seconds', 'seen'], `tabs[${i}]`);
    const tabId = reqUuid(t, 'tab_id');
    if (ids.has(tabId)) throw badRequest('duplicate_tab', `tabs[${i}] repeats a tab_id.`);
    ids.add(tabId);
    const state = t['state'];
    if (typeof state !== 'string' || !STATES.has(state)) throw badRequest('invalid_field', 'Field "state" must be ready, working or finished.');
    return {
      tab_id: tabId,
      site: reqString(t, 'site', { max: 24, pattern: SITE_NAME, patternHint: 'must be a site name' }),
      title: cleanTitle(t['title']),
      state: state as BrowserTabState,
      state_seconds_ago: reqInt(t, 'state_seconds_ago', 0, MAX_AGE_SECONDS),
      ran_seconds: optInt(t, 'ran_seconds', 0, MAX_AGE_SECONDS) ?? null,
      seen: reqBool(t, 'seen'),
    };
  });
  const now = ctx.now();
  try {
    await svc.db.transaction(async (tx) => {
      await replaceBrowserTabs(user.userId, tx, browser, tabs, now);
    });
  } catch (err) {
    // Two browsers of one account naming the same tab id: a copied profile, not something to crash over.
    const info = dbErrorInfo(err);
    if (info.code === SQLSTATE.uniqueViolation) throw conflict('tab_taken', 'Another browser already reports one of these tabs.');
    throw err;
  }
  const res: BrowserTabsResponse = { stored: tabs.length };
  return ok(res);
}
