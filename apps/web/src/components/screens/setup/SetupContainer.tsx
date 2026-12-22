'use client';

import { useAppData } from '@/components/app/AppData';
import { SetupScreen } from './SetupScreen';

/** Setup progress is derived from the queue, so it reads the app's one queue poll. */
export function SetupContainer() {
  const { queue, loading, error, refresh } = useAppData();
  return <SetupScreen setup={queue?.setup ?? null} loading={loading} error={error} onReload={() => void refresh()} />;
}
