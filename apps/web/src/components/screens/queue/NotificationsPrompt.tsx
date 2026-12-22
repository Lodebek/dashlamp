'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getNotifications, turnOnNotifications } from '@/data/api';
import type { NotificationsView } from '@/data/types';
import { BRAND } from '@/lib/brand';
import { Button, IconButton } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { useToast } from '@/components/ui/Toast';

const DISMISSED_KEY = `${BRAND.storagePrefix}-notify-prompt-dismissed`;

function dismissed(): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function dismiss(): void {
  try {
    localStorage.setItem(DISMISSED_KEY, '1');
  } catch {
    // No storage: it shows again next time, which is harmless.
  }
}

/**
 * Offered once on the Queue: a one-line invitation to turn notifications on, for a paired device
 * that has them off. Gone for good once dismissed or turned on. The full control is on Devices.
 */
export function NotificationsPrompt() {
  const [view, setView] = useState<NotificationsView | null>(null);
  const [hidden, setHidden] = useState(true);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (dismissed()) return;
    let live = true;
    getNotifications()
      .then((v) => {
        if (!live) return;
        setView(v);
        setHidden(false);
      })
      .catch(() => undefined); // nothing to offer if the server cannot be asked
    return () => {
      live = false;
    };
  }, []);

  if (hidden || !view || (view.state !== 'off' && view.state !== 'ios_install')) return null;

  const close = () => {
    dismiss();
    setHidden(true);
  };

  const turnOn = () => {
    setBusy(true);
    // Straight from the tap: the browser only asks in answer to one.
    turnOnNotifications()
      .then((v) => {
        setView(v);
        if (v.state === 'on') {
          close();
          toast({ title: 'Notifications on', description: 'You will get one when a session needs you while you are away.' });
        } else if (v.state === 'blocked') {
          close();
          toast({ title: 'Notifications are blocked', description: 'The Devices page says how to allow them.', tone: 'info' });
        }
      })
      .catch((e: unknown) => toast({ title: 'Notifications not turned on', description: e instanceof Error ? e.message : undefined, tone: 'error' }))
      .finally(() => setBusy(false));
  };

  return (
    <aside aria-label="Notifications" className="flex items-center gap-3 rounded-2xl border border-line bg-surface px-3.5 py-2.5">
      <Icon name="bell" size={20} className="shrink-0 text-accent" />
      {view.state === 'off' ? (
        <>
          <p className="min-w-0 flex-1 text-sm text-ink">Get a notification when a session needs you?</p>
          <Button size="sm" variant="primary" loading={busy} onClick={turnOn}>
            Turn on
          </Button>
        </>
      ) : (
        <p className="min-w-0 flex-1 text-sm text-ink">
          Want notifications on this iPhone?{' '}
          <Link href="/app/devices" className="font-medium text-accent underline underline-offset-2">
            Add the app to your Home Screen first
          </Link>
          .
        </p>
      )}
      <IconButton icon="x" label="Not now" size="sm" onClick={close} />
    </aside>
  );
}
