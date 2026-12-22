import type { SetupStep, SetupSummary } from '@/data/types';
import type { QueueResponse } from '@/data/wire';
import { BRAND } from '@/lib/brand';

const SETUP_ORDER: SetupStep['id'][] = ['account', 'install', 'pair_pc', 'pair_phone', 'trust_phone', 'test_reply'];

/**
 * Where a person is in setup, worked out from the queue (there is no setup route).
 *
 * A PC that has paired but not yet checked in is "waiting", not a problem: the setup command
 * starts the program by itself a moment after the code is approved, so everybody passes through
 * this state. It used to be shown as a yellow "This needs a look" box with the "Enter the code"
 * button still under it, and the first person to see it read it as an error (December 19, 2026).
 */
export function setupFrom(q: Pick<QueueResponse, 'pcs' | 'phones' | 'replies' | 'sessions'>): SetupSummary {
  const livePcs = q.pcs.filter((p) => !p.revoked);
  const pcPaired = livePcs.length > 0;
  const pcSynced = livePcs.some((p) => p.last_seen_at !== null);
  const livePhones = new Set(q.phones.filter((p) => !p.revoked).map((p) => p.device_id));
  const fromPhones = q.replies.filter((r) => livePhones.has(r.device_id));
  const delivered = fromPhones.some((r) => r.status === 'delivered');
  const refusedAsUnknown = fromPhones.some((r) => r.status === 'rejected' && r.reason === 'unknown_device');

  const done: Record<SetupStep['id'], boolean> = {
    account: true,
    install: pcPaired,
    pair_pc: pcPaired && pcSynced,
    pair_phone: livePhones.size > 0,
    trust_phone: delivered,
    test_reply: delivered,
  };
  let currentGiven = false;
  const steps: SetupStep[] = SETUP_ORDER.map((stepId) => {
    if (done[stepId]) return { id: stepId, state: 'done' };
    if (currentGiven) return { id: stepId, state: 'todo' };
    currentGiven = true;
    if (stepId === 'pair_pc' && pcPaired && !pcSynced) {
      return {
        id: stepId,
        state: 'waiting',
        note: `The setup command starts the program on your PC by itself; this page moves on when it connects. If you paired with \`${BRAND.cli} pair\`, run \`${BRAND.cli} start\` on the PC now.`,
      };
    }
    if (stepId === 'trust_phone' && refusedAsUnknown) {
      return {
        id: stepId,
        state: 'problem',
        problem: `Your PC refused a reply because it does not trust that phone yet. On the PC, run \`${BRAND.cli} phones\`, then \`${BRAND.cli} trust <code>\`.`,
      };
    }
    return { id: stepId, state: 'current' };
  });
  return { steps, done: steps.filter((x) => x.state === 'done').length, total: steps.length, sessions_seen: q.sessions.length };
}
