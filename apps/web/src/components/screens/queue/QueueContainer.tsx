'use client';

import { useAppData } from '@/components/app/AppData';
import { withMode } from '@/lib/notify-prefs';
import { useNotifyPrefs } from '@/lib/use-notify-prefs';
import { NotificationsPrompt } from './NotificationsPrompt';
import { QueueScreen } from './QueueScreen';

export function QueueContainer() {
  const { queue, loading, error, updatedAt, refresh, mark, markAll } = useAppData();
  const prefs = useNotifyPrefs();
  return (
    <QueueScreen
      queue={queue}
      loading={loading}
      error={error}
      updatedAt={updatedAt}
      onRefresh={() => void refresh()}
      prompt={<NotificationsPrompt />}
      onMark={(item, read) => {
        // Only a finish this device saw can be marked; the server refuses a stale one.
        if (item.session.finished_at !== null) void mark(item.session.session_id, item.session.finished_at, read);
      }}
      onMarkAllRead={() => void markAll()}
      notify={prefs.status === 'ready' ? { prefs: prefs.prefs, onMode: (id, mode) => prefs.change((p) => withMode(p, id, mode)) } : null}
    />
  );
}
