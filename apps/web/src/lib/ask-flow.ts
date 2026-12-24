/** Watching a request to end a session or to show a PC's code, and the words for it. No React here. */
import type { AskResponse } from '@/data/wire';

/** After this long without the computer taking the request, it is said to be unreachable. */
export const ASK_UNREACHABLE_AFTER_MS = 30_000;
const GIVE_UP_AFTER_MS = 6 * 60_000;
const POLL_MS = 1200;

export type AskOutcome = { kind: 'done' } | { kind: 'refused'; reason: string } | { kind: 'unreachable' } | { kind: 'no_answer' };

export interface AskDeps {
  get(requestId: string): Promise<AskResponse>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export async function followAsk(requestId: string, deps: AskDeps): Promise<AskOutcome> {
  const began = deps.now();
  for (;;) {
    await deps.sleep(POLL_MS);
    let r: AskResponse | null = null;
    try {
      r = await deps.get(requestId);
    } catch {
      // This device may be offline for a moment; ask again.
    }
    if (r?.status === 'done') return { kind: 'done' };
    if (r?.status === 'refused') return { kind: 'refused', reason: r.reason ?? '' };
    if (r?.status === 'expired') return { kind: 'no_answer' };
    const waited = deps.now() - began;
    if (waited >= ASK_UNREACHABLE_AFTER_MS && r?.status !== 'taken') return { kind: 'unreachable' };
    if (waited >= GIVE_UP_AFTER_MS) return { kind: 'no_answer' };
  }
}

/** Why a session was not ended, in plain words. */
export function endFailureText(outcome: Exclude<AskOutcome, { kind: 'done' }>, pc: string): string {
  if (outcome.kind === 'unreachable') return `${pc} is not reachable. If it comes back within 5 minutes, it will still end the session.`;
  if (outcome.kind === 'no_answer') return `${pc} did not answer, so it is not known whether the session ended. Check on that computer.`;
  switch (outcome.reason) {
    case 'not_ours':
      return 'This session was not started from a device, or its window is already closed.';
    case 'not_unlocked':
      return `${pc} had no recent unlock from this device, so nothing was ended. Close the app, open and unlock it, then try again.`;
    case 'end_failed':
      return `${pc} could not end the session. Close its window on that computer.`;
    case 'unknown_device':
    case 'revoked_device':
      return `${pc} does not trust this device, so nothing was ended.`;
    case 'expired':
    case 'not_yet_valid':
    case 'lifetime_too_long':
      return `${pc} found the request out of date. Check the clock on this device and try again.`;
    default:
      return `${pc} did not accept the request, so nothing was ended.`;
  }
}
