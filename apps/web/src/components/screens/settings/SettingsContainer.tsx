'use client';

import { useMemo } from 'react';
import { getNotifications } from '@/data/api';
import { useAppData } from '@/components/app/AppData';
import { useNotifyPrefs } from '@/lib/use-notify-prefs';
import { useResource } from '@/lib/use-resource';
import { NotificationsCard } from '../devices/NotificationsCard';
import { NotifySettings } from './NotifySettings';
import { SettingsScreen } from './SettingsScreen';

export function SettingsContainer() {
  const { queue } = useAppData();
  const prefs = useNotifyPrefs();
  const push = useResource(getNotifications);
  const titles = useMemo(() => new Map((queue?.items ?? []).map((i) => [i.session.session_id, i.session.title])), [queue]);
  return (
    <SettingsScreen
      notifySettings={
        <NotifySettings
          status={prefs.status}
          prefs={prefs.prefs}
          savedAt={prefs.savedAt}
          onChange={prefs.change}
          titles={titles}
          pushUnavailable={push.data?.state === 'unavailable'}
        />
      }
      notifications={<NotificationsCard />}
    />
  );
}
