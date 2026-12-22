'use client';

import { useState } from 'react';
import { getNotifications, sendTestNotification, turnOffNotifications, turnOnNotifications } from '@/data/api';
import type { NotificationsView } from '@/data/types';
import { BRAND } from '@/lib/brand';
import { useResource } from '@/lib/use-resource';
import { Badge } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Icon } from '@/components/ui/icons';
import { useToast } from '@/components/ui/Toast';

/** How to undo "Block", in each place a person might have pressed it. */
const UNBLOCK: Record<NotificationsView['platform'], string> = {
  android: 'Tap the icon to the left of the address, then Permissions, and allow Notifications. Then come back here.',
  ios: `Open Settings, then Notifications, then ${BRAND.name}, and allow notifications. Then come back here.`,
  desktop: 'Click the icon to the left of the address, and allow Notifications for this site. Then come back here.',
};

export interface NotificationsPanelProps {
  view: NotificationsView;
  busy: 'on' | 'off' | null;
  error: string | null;
  onTurnOn: () => void;
  onTurnOff: () => void;
  onCheckAgain: () => void;
  /** Sends one test push to this phone. */
  onTest?: () => void;
  testing?: boolean;
}

/** Notifications for this device, in every state. Presentational. */
export function NotificationsPanel({ view, busy, error, onTurnOn, onTurnOff, onCheckAgain, onTest, testing }: NotificationsPanelProps) {
  const { state } = view;
  if (state === 'not_paired') return null;
  if (state === 'unavailable') {
    return (
      <p className="mt-3 flex items-start gap-2 text-sm text-ink-2">
        <Icon name="bell" size={16} className="mt-0.5 shrink-0" />
        <span>Pushes start once this server has its push keys. Your choices above are saved meanwhile.</span>
      </p>
    );
  }
  return (
    <Card className="mt-3 flex flex-col gap-3" aria-labelledby="notify-h">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="notify-h" className="flex items-center gap-2 font-semibold text-ink">
          <Icon name="bell" size={18} className="text-ink-2" />
          Push on this device
        </h3>
        {state === 'on' ? (
          <Badge tone="green" icon="check">On</Badge>
        ) : state === 'blocked' ? (
          <Badge tone="amber" icon="alert">Blocked</Badge>
        ) : state === 'off' ? (
          <Badge tone="neutral">Off</Badge>
        ) : null}
      </div>

      {state === 'off' ? (
        <>
          <p className="text-sm text-ink-2">This phone is not subscribed. Turn it on to get a notification here when a session needs you and your PC says you are away.</p>
          <Button key="on" variant="primary" icon="bell" loading={busy === 'on'} onClick={onTurnOn} className="self-start">
            Turn on notifications
          </Button>
        </>
      ) : state === 'on' ? (
        <>
          <p className="text-sm text-ink-2">This phone is subscribed. It gets a notification when a session needs you while you are away from your PC.</p>
          {view.platform === 'android' ? (
            <p className="text-sm text-ink-2" data-testid="popup-help">
              To have {BRAND.name} notifications pop up over what you are doing: in Android&apos;s notification settings for {BRAND.name}, turn on Pop on screen.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {onTest ? (
              <Button size="sm" icon="bell" loading={testing} onClick={onTest}>
                Send a test notification
              </Button>
            ) : null}
            {/* Keyed: a new button, not the blue one fading to white under the person's finger. */}
            <Button key="off" size="sm" loading={busy === 'off'} onClick={onTurnOff}>
              Turn off
            </Button>
          </div>
        </>
      ) : state === 'blocked' ? (
        <>
          <p className="text-sm text-ink-2">This browser was told not to show notifications from {BRAND.name}. {UNBLOCK[view.platform]}</p>
          <Button size="sm" icon="refresh" onClick={onCheckAgain} className="self-start">
            Check again
          </Button>
        </>
      ) : state === 'ios_install' ? (
        <div className="text-sm text-ink-2">
          <p>On iPhone and iPad, notifications work only in the app on your Home Screen.</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>Tap Share, then Add to Home Screen.</li>
            <li>Open {BRAND.name} from your Home Screen.</li>
            <li>Sign in and pair the device there, then turn notifications on.</li>
          </ol>
          <p className="mt-2">The Home Screen app keeps its own sign-in, separate from Safari.</p>
        </div>
      ) : state === 'ios_other_browser' ? (
        <p className="text-sm text-ink-2">
          On iPhone and iPad, notifications need Safari. Open this page in Safari, then add it to your Home Screen.
        </p>
      ) : (
        <p className="text-sm text-ink-2">This browser can&apos;t show notifications from websites. Use a current Chrome, Edge, Firefox or Safari.</p>
      )}

      {error ? (
        <Banner tone="error" title="Notifications not changed" live>
          {error}
        </Banner>
      ) : null}
    </Card>
  );
}

/** The panel with its data: this device's state, and turning notifications on and off. */
export function NotificationsCard() {
  const res = useResource(getNotifications);
  const [busy, setBusy] = useState<'on' | 'off' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const toast = useToast();
  if (!res.data) return null; // loading, or the server could not be asked: nothing to offer yet

  const test = () => {
    setTesting(true);
    sendTestNotification()
      .then((r) => {
        if (!r.sent) setError('The test notification did not go out. Turn notifications off and on again, then retry.');
        else setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'The test notification did not go out. Try again.'))
      .finally(() => setTesting(false));
  };

  const run = (which: 'on' | 'off', action: () => Promise<NotificationsView>) => {
    setBusy(which);
    setError(null);
    // Called straight from the click: turning on asks the browser first, which needs the tap.
    action()
      .then((view) => {
        res.setData(() => view);
        if (which === 'on' && view.state === 'on') {
          toast({ title: 'Notifications on', description: 'Sending you a test notification now.' });
          test();
        }
        if (which === 'off' && view.state !== 'on') toast({ title: 'Notifications off', tone: 'info' });
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Something went wrong. Try again.'))
      .finally(() => setBusy(null));
  };

  return (
    <NotificationsPanel
      view={res.data}
      busy={busy}
      error={error}
      onTurnOn={() => run('on', turnOnNotifications)}
      onTurnOff={() => run('off', turnOffNotifications)}
      onCheckAgain={() => void res.reload()}
      onTest={test}
      testing={testing}
    />
  );
}
