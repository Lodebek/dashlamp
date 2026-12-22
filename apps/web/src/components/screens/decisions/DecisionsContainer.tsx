'use client';

import { approveDecision, getDecisions, killDecision, supersedeDecision } from '@/data/api';
import { useResource } from '@/lib/use-resource';
import { useAppData } from '@/components/app/AppData';
import { useToast } from '@/components/ui/Toast';
import { DecisionsScreen } from './DecisionsScreen';

export function DecisionsContainer() {
  const res = useResource(getDecisions, { pollMs: 15_000 });
  const { refresh } = useAppData();
  const toast = useToast();
  const after = async () => {
    await res.reload();
    void refresh();
  };
  /** Runs an action; on failure shows the server's reason and rethrows so the sheet stays open. */
  const attempt = async (what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      toast({ title: `Couldn't ${what}`, description: e instanceof Error ? e.message : 'Nothing changed. Try again.', tone: 'error' });
      void res.reload();
      throw e;
    }
  };
  return (
    <DecisionsScreen
      data={res.data}
      loading={res.loading}
      error={res.error}
      onReload={() => void res.reload()}
      onApprove={(d) =>
        attempt('approve it', async () => {
          await approveDecision(d.decision_id);
          await after();
          toast({ title: 'Approved', description: `Sessions in ${d.project_slug ?? 'every project'} hear it on their next prompt.` });
        })
      }
      onKill={(d) =>
        attempt('kill it', async () => {
          await killDecision(d.decision_id);
          await after();
          toast({
            title: 'Killed',
            description: d.status === 'PROPOSED' ? 'No session was told about it.' : 'Sessions that heard it are told it is retracted.',
          });
        })
      }
      onSupersede={(d, summary) =>
        attempt('replace it', async () => {
          await supersedeDecision(d.decision_id, summary);
          await after();
          toast({ title: 'Replaced', description: 'Sessions are told what changed on their next prompt.' });
        })
      }
    />
  );
}
