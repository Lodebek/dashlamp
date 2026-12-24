'use client';

import type { SessionDetailView } from '@/data/types';
import { markAction, statusLine } from '@/lib/queue-groups';
import { useNow } from '@/lib/use-now';
import { PageHeader } from '@/components/app/Page';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';

/**
 * The page of one AI chat tab the browser extension reported. It says what it shows: the state and
 * the title. Nothing here can be sent to the tab, so there is no composer.
 */
export function BrowserChatScreen({ detail, onMark }: { detail: SessionDetailView; onMark: (read: boolean) => void }) {
  const now = useNow();
  const { session, browser } = detail;
  const action = markAction(detail);
  return (
    <>
      <PageHeader
        title={session.title}
        subtitle={
          <>
            {browser?.site} · {browser?.device}
          </>
        }
        back={{ href: '/app', label: 'Back to Queue' }}
      />
      <main id="main" tabIndex={-1} className="mx-auto w-full max-w-3xl px-gutter pt-4 outline-none">
        <Card>
          <p className="text-lg font-semibold text-ink">{now ? statusLine(detail, now) : ''}</p>
          <p className="mt-2 text-ink-2">Shows state and title. Read and answer this chat in its tab on {browser?.device}.</p>
          {action ? (
            <Button className="mt-3" icon="check" variant="secondary" onClick={() => onMark(action === 'read')}>
              {action === 'read' ? 'Mark read' : 'Mark unread'}
            </Button>
          ) : null}
        </Card>
      </main>
    </>
  );
}
