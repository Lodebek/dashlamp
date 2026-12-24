/** What happens after "Sign and start", and the words for it. No React here, so it can be tested. */
import type { StartResponse } from '@/data/wire';

/** After this long without the computer taking the request, it is taken back and said to be unreachable. */
export const UNREACHABLE_AFTER_MS = 30_000;
/** A request lives five minutes; after a little more than that nothing further can come of it. */
export const GIVE_UP_AFTER_MS = 6 * 60_000;
const POLL_MS = 1500;

export type StartState =
  | { kind: 'sent'; taken: boolean }
  | { kind: 'started'; session_id: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'unreachable' }
  | { kind: 'no_answer' };

export interface FollowDeps {
  get(requestId: string): Promise<StartResponse>;
  /** Takes the request back if no computer has it yet; answers with where it stands. */
  withdraw(requestId: string): Promise<StartResponse>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

function settled(r: StartResponse): StartState | null {
  if (r.status === 'started' && r.session_id) return { kind: 'started', session_id: r.session_id };
  if (r.status === 'refused') return { kind: 'refused', reason: r.reason ?? '' };
  if (r.status === 'withdrawn') return { kind: 'unreachable' };
  if (r.status === 'expired') return { kind: 'no_answer' };
  return null;
}

/** Watches one request until it is over, reporting each change. `stopped` ends the watching early. */
export async function followStart(requestId: string, deps: FollowDeps, report: (s: StartState) => void, stopped: () => boolean = () => false): Promise<void> {
  const began = deps.now();
  let taken = false;
  report({ kind: 'sent', taken });
  while (!stopped()) {
    await deps.sleep(POLL_MS);
    const waited = deps.now() - began;
    let r: StartResponse | null = null;
    try {
      // "Nothing was started" is only said once the request has really been taken back.
      r = !taken && waited >= UNREACHABLE_AFTER_MS ? await deps.withdraw(requestId) : await deps.get(requestId);
    } catch {
      // This device may be offline for a moment; ask again.
    }
    if (stopped()) return;
    const end = r ? settled(r) : null;
    if (end) return report(end);
    if (r?.status === 'taken' && !taken) {
      taken = true;
      report({ kind: 'sent', taken });
    }
    if (waited >= GIVE_UP_AFTER_MS) return report({ kind: 'no_answer' });
  }
}

/** Why the computer said no, in plain words. */
export function refusalText(reason: string, pc: string): string {
  switch (reason) {
    case 'unknown_device':
    case 'revoked_device':
      return `${pc} does not trust this device. Pair it, then press Yes on the computer.`;
    case 'bad_signature':
      return 'The signature did not match this device.';
    case 'not_unlocked':
      return `${pc} had no recent unlock from this device. Close the app, open and unlock it, then try again.`;
    case 'wrong_pc':
      return 'It was meant for another computer.';
    case 'expired':
    case 'not_yet_valid':
    case 'lifetime_too_long':
      return `It was out of date when it arrived. Check the clock on this device and on ${pc}.`;
    case 'replayed':
      return 'It had already been used.';
    case 'sealed_for_other_keys':
      return `${pc} could not open it. Compare its code again on the Devices page.`;
    case 'unknown_folder':
      return `That folder is no longer offered on ${pc}.`;
    case 'folder_changed':
      return 'That folder has moved, or now leads somewhere else.';
    case 'hourly_limit':
      return `${pc} has already started 6 sessions from your devices in the last hour.`;
    case 'open_limit':
      return `5 sessions started from your devices are still open on ${pc}. Close one first.`;
    case 'needs_tmux':
      return 'Starting sessions from another device is not set up on this computer yet (it needs tmux).';
    case 'no_claude':
      return `Claude Code was not found on ${pc}.`;
    case 'not_set_up':
      return 'Starting sessions from another device is not set up on this computer yet.';
    case 'launch_failed':
      return `The session window could not be opened on ${pc}.`;
    default:
      return `${pc} could not read the request. Update the program on that computer.`;
  }
}

export function statusTitle(state: StartState, pc: string): string {
  switch (state.kind) {
    case 'sent':
      return `Sent to ${pc}`;
    case 'started':
      return `Started on ${pc}`;
    case 'refused':
      return `Refused: ${refusalText(state.reason, pc)}`;
    case 'unreachable':
      return `${pc} is not reachable. Nothing was started.`;
    case 'no_answer':
      return `${pc} did not answer. Look at the computer before trying again.`;
  }
}
