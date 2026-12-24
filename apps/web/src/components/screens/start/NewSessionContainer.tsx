'use client';

import { getStartView } from '@/data/api';
import { useResource } from '@/lib/use-resource';
import { NewSessionScreen } from './NewSessionScreen';

export function NewSessionContainer() {
  const res = useResource(getStartView, { pollMs: 5000 });
  return <NewSessionScreen view={res.data} loading={res.loading} error={res.error} onReload={() => void res.reload()} />;
}
