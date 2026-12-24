/** A Queue row says which tool ran the session and, when the page has it, what the agent last said. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SessionRow } from '../src/components/screens/queue/QueueItems';
import type { PcView, QueueItem } from '../src/data/types';
import { saidLine } from '../src/lib/queue-groups';

const NOW = 1_800_000_000;
vi.mock('@/lib/use-now', () => ({ useNow: () => NOW }));

const wait = (kind: 'stop' | 'permission' | 'question', excerpt: string) =>
  ({ wait_event_id: 'w', session_id: 's', kind, answerable: false, assistant_excerpt: excerpt, detail: {}, redactions: [], incomplete: false, opened_at: NOW - 60 }) as unknown as QueueItem['wait'];

function row(adapter: 'antigravity' | 'claude-code', w: QueueItem['wait']): string {
  const item = {
    pc_device_id: 'pc',
    wait: w,
    session: { session_id: 's', adapter, title: 'Fix the login page', status: 'IDLE', updated_at: NOW - 60, reports_unread: true, finished_at: NOW - 120, unread_since: NOW - 120, failed: false, ran_seconds: null, ready: false },
  } as unknown as QueueItem;
  return renderToStaticMarkup(createElement(SessionRow, { item, pc: { device_id: 'pc', name: 'Desk PC' } as PcView, list: 'new' }));
}

describe('a New results row', () => {
  it('names the tool of an Antigravity session, and shows no third line without text', () => {
    const html = row('antigravity', wait('stop', ''));
    expect(html).toContain('Finished 2 min ago · Desk PC · Antigravity');
    expect(html.match(/<p /g)).toHaveLength(2);
  });

  it('carries one line of what the agent last said', () => {
    const html = row('claude-code', wait('stop', '## Done\n\nThe **login** page works; see `app.ts`.'));
    expect(html).toContain('Desk PC · Claude Code');
    expect(html).toContain('Done The login page works; see app.ts.');
  });

  it('never shows a permission request as something said', () => {
    expect(saidLine(wait('permission', '{"command":"x"}'))).toBeNull();
    expect(saidLine(null)).toBeNull();
  });
});
