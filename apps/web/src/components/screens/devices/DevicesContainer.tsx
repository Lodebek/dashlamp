'use client';

import { getDevices, renamePc, revokeDevice } from '@/data/api';
import { useResource } from '@/lib/use-resource';
import { useAppData } from '@/components/app/AppData';
import { useToast } from '@/components/ui/Toast';
import { DevicesScreen } from './DevicesScreen';

export function DevicesContainer() {
  const res = useResource(getDevices, { pollMs: 10_000 });
  const { refresh } = useAppData();
  const toast = useToast();
  return (
    <DevicesScreen
      data={res.data}
      loading={res.loading}
      error={res.error}
      onReload={() => void res.reload()}
      onRevoke={async (id) => {
        await revokeDevice(id);
        await res.reload();
        void refresh();
        toast({ title: 'Access revoked', description: 'Replies from it are refused from now on.' });
      }}
      onRename={async (id, name) => {
        const saved = await renamePc(id, name);
        // Read again here and for the rest of the app (Queue, session pages), as after a revoke.
        await res.reload();
        void refresh();
        toast({ title: 'PC renamed', description: `It shows as ${saved} from now on.` });
      }}
      onDevicePaired={() => {
        void res.reload();
        void refresh();
      }}
    />
  );
}
