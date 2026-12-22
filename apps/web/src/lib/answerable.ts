import type { PcView, QueueItem } from '@/data/types';

/**
 * True when the user can answer this session from here right now: a hook on the PC is holding the
 * wait open for a reply (the PC decides that, see the companion's presence rules), the PC is
 * online, and it has not been removed. Whether the PC says "away" no longer matters: what is
 * waiting is listed, and answerable, while the person is at the PC too.
 */
/**
 * Is a "delivered" reply about an earlier question than the one open now? A delivered reply closes
 * the question it answered, so when the agent asks again the new question must not be locked by
 * the old confirmation (first panel trial, December 19, 2026: the second question could not be
 * answered until "Dismiss" was pressed).
 *
 * The reply names the question it answered, and that alone decides. Times must not: the PC stamps
 * when a question opened, the server stamps when it heard the reply was delivered, and an agent
 * that asks again at once opens the next question before that news has reached the server. Going
 * by times, a page opened afterwards then kept the new question locked (seen December 20, 2026:
 * delivered at :34.739 on the PC, next question opened at :34.845, the server heard a second
 * later). `sentFor` and the times are only for a reply that does not say what it answered.
 */
export function isEarlierReply(
  reply: { state: string; updated_at: number; wait_event_id?: string },
  open: { wait_event_id: string; opened_at: number } | null | undefined,
  sentFor: string | null,
): boolean {
  if (reply.state !== 'delivered' || !open) return false;
  const answered = reply.wait_event_id || sentFor;
  return answered ? open.wait_event_id !== answered : open.opened_at >= reply.updated_at;
}

export function canAnswerHere(item: QueueItem, pc: PcView | undefined): boolean {
  // "checking" counts: the PC was only asked to check in a moment ago, and a reply sent meanwhile waits for it.
  return !!item.wait?.answerable && (pc?.connection === 'online' || pc?.connection === 'checking') && !pc.revoked;
}
