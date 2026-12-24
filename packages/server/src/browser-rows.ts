/**
 * Chat tabs on the Queue, and the rule that keeps a tab from appearing twice.
 *
 * The same browser tab can reach the server two ways: from the DashLamp extension itself
 * (browser_tabs), and, on a PC that also runs Amberlight, from Amberlight's own extension through
 * the PC program (a session with adapter 'browser'). The two have no id in common; they have the
 * site and the title, which both clean the same way.
 *
 * THE RULE: the extension's row wins. Each live extension row hides at most one PC-reported browser
 * row with the same site and title; any PC row left over is another tab and stays. A row from a
 * browser that has gone quiet hides nothing.
 */
import { projectSlugFromPath } from '@dashlamp/core';
import type { BrowserSession, QueueSession } from './api-types.js';
import type { BrowserTabRow } from './data/browser-tabs.js';

/** How the PC program names a browser row's project: a slug of the site's name. */
export const siteSlug = (site: string): string => projectSlugFromPath(site);

export function browserSessions(rows: readonly BrowserTabRow[], now: number, quietAfterSeconds: number): BrowserSession[] {
  return rows.map((r) => {
    // While a reply is being written the extension reports every few minutes, so silence means it is gone.
    const quiet = r.state === 'working' && now - r.synced_at > quietAfterSeconds;
    return {
      pc_device_id: r.browser_id,
      session_id: r.tab_id,
      project_slug: siteSlug(r.site),
      adapter: 'browser',
      title: r.title,
      status: quiet ? 'UNRESPONSIVE' : r.state === 'working' ? 'WORKING' : 'IDLE',
      current_task: null,
      updated_at: r.updated_at,
      synced_at: r.synced_at,
      reports_unread: true,
      finished_at: r.state === 'finished' ? r.finished_at : null,
      unread_since: r.state === 'finished' && r.unread ? r.finished_at : null,
      failed: false,
      ran_seconds: r.state === 'finished' ? r.ran_seconds : null,
      ready: r.state === 'ready',
      browser: { site: r.site, browser_name: r.browser_name, device_name: r.device_name },
    };
  });
}

export function withoutReportedTwice(fromPcs: readonly QueueSession[], fromExtension: readonly BrowserSession[]): QueueSession[] {
  const key = (s: QueueSession) => `${s.project_slug}\n${s.title}`;
  const left = new Map<string, number>();
  for (const s of fromExtension) if (s.status !== 'UNRESPONSIVE') left.set(key(s), (left.get(key(s)) ?? 0) + 1);
  return fromPcs.filter((s) => {
    if (s.adapter !== 'browser') return true;
    const n = left.get(key(s)) ?? 0;
    if (n === 0) return true;
    left.set(key(s), n - 1);
    return false;
  });
}
