'use client';

import Link from 'next/link';
import { useContext, type ReactNode } from 'react';
import type { SessionMode } from '@/lib/notify-prefs';
import { buttonClasses } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { Sheet } from '@/components/ui/Sheet';
import { LinkPrefetch } from '@/components/ui/link-prefetch';
import { SessionNotifyChoice } from '@/components/ui/SessionNotifyChoice';

/** The session a sheet is about. `action` is the mark that applies to it now, if any (see markAction). */
export interface SheetTarget {
  id: string;
  title: string;
  action: 'read' | 'unread' | null;
}

/**
 * What a "..." opens, on a Queue row and in the session page's header: Mark read or Mark unread
 * (whichever applies), this phone's Notifications choice for the session, and optionally Open.
 * Large tap targets, nothing that needs hover.
 */
export function RowSheet({
  target,
  onClose,
  onMark,
  mode,
  onMode,
  showOpen = true,
  children,
}: {
  target: SheetTarget | null;
  onClose: () => void;
  onMark?: (read: boolean) => void;
  /** This phone's choice for the session; absent until loaded (or when this browser is not a paired phone). */
  mode?: SessionMode | null;
  onMode?: (sessionId: string, mode: SessionMode) => void;
  /** The Queue's rows offer Open; the session page is already open. */
  showOpen?: boolean;
  children?: ReactNode;
}) {
  const prefetch = useContext(LinkPrefetch);
  const action = target && onMark ? target.action : null;
  const id = target?.id ?? '';
  return (
    <Sheet open={target !== null} onClose={onClose} title={target?.title ?? ''}>
      {target ? (
        <div className="flex flex-col gap-4">
          {action ? (
            <button
              type="button"
              className={buttonClasses('secondary', 'lg') + ' w-full justify-start'}
              onClick={() => {
                onMark?.(action === 'read');
                onClose();
              }}
            >
              <Icon name={action === 'read' ? 'check' : 'refresh'} size={20} />
              {action === 'read' ? 'Mark read' : 'Mark unread'}
            </button>
          ) : null}
          {mode && onMode ? <SessionNotifyChoice mode={mode} onChange={(m) => onMode(id, m)} /> : null}
          {children}
          {showOpen ? (
            <Link href={`/app/session/${id}`} prefetch={prefetch} className={buttonClasses('primary', 'lg') + ' w-full'} onClick={onClose}>
              Open
            </Link>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}
