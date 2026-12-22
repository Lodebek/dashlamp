/**
 * Is a PC reachable? Decided without a PC having to check in on a timer.
 *
 * A PC used to tell the server it was alive every two minutes. On the hosted plan that alone kept
 * the database awake, and paid for, around the clock. Now a PC watches the account's change
 * counter (a cached number that costs no database time) and checks in when it moves. So an old
 * check-in no longer means the PC is gone; it may simply have had nothing to say. When someone
 * looks (a page or a tool reads the queue) and a PC's last check-in is old, the server "knocks":
 * it raises the counter and notes the time. A running PC notices within its polling interval and
 * checks in, which raises the counter again so the page reads the queue once more.
 *
 *   online       checked in recently, or since the last knock
 *   checking     knocked a moment ago; no answer yet
 *   unreachable  knocked, and the grace period passed without a check-in
 *   never_synced paired, never checked in
 *
 * A PC running an older program still checks in every two minutes and so always reads "online".
 */

export type PcReach = 'online' | 'checking' | 'unreachable' | 'never_synced';

/** How long after a knock a running PC is given to check in: its slowest poll (10 s), a failed attempt that is retried after twenty, a sync. */
export const KNOCK_GRACE_SECONDS = 40;
/** A PC that stayed silent is asked again at most this often, however many pages are looking. */
export const KNOCK_AGAIN_SECONDS = 300;

export interface ReachInput {
  last_seen_at: number | null;
  revoked: boolean;
}

/** Should the server knock now? True when a live PC's check-in is old and nobody has just asked. */
export function shouldKnock(pcs: ReachInput[], knockedAt: number | null, now: number, freshSeconds: number): boolean {
  return pcs.some((pc) => {
    if (pc.revoked || pc.last_seen_at === null) return false;
    if (now - pc.last_seen_at <= freshSeconds) return false;
    if (knockedAt === null || knockedAt <= pc.last_seen_at) return true; // nobody has asked since it last spoke
    return now - knockedAt > KNOCK_AGAIN_SECONDS; // asked, silent, and that was a while ago
  });
}

/** One PC's state, given the time of the last knock (after any knock made for this answer). */
export function pcReach(pc: ReachInput, knockedAt: number | null, now: number, freshSeconds: number): PcReach {
  if (pc.last_seen_at === null) return 'never_synced';
  if (now - pc.last_seen_at <= freshSeconds) return 'online';
  if (knockedAt === null || knockedAt <= pc.last_seen_at) return 'online';
  return now - knockedAt <= KNOCK_GRACE_SECONDS ? 'checking' : 'unreachable';
}
