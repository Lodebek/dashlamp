/**
 * Why a session cannot be answered from a device: one reason, picked from what this PC knows. The
 * device shows one sentence for it (apps/web/src/lib/no-reply.ts). undefined: it can be answered,
 * or the hooks have only just reported and the listener has not had time to register.
 */
import type { AdapterId, NoReply, SessionStatus } from '@dashlamp/core';

/** The standing listener's hook timeout (adapter-claude-code/install.mjs): the longest a session is listened for. */
export const LISTEN_LIMIT_SECONDS = 7 * 24 * 3600;
/** A listener starts beside the hook that reports, so it gets this long to register before it counts as missing. */
export const LISTENER_START_SECONDS = 30;

export interface HookedFacts {
  adapter: AdapterId;
  status: SessionStatus;
  /** A hook or a listener of ours is holding an open wait for it. */
  answerable: boolean;
  /** This PC trusts at least one device; without one it holds nothing open. */
  trusted: boolean;
  /** A standing listener has registered for this session at some time. */
  listened: boolean;
  /** How its last stop was reported: by hooks with a listener, or by hooks that hold the stop themselves. */
  stopMode?: 'block' | 'rewake' | 'listen';
  /** The tool said at its last stop that it is still busy (background work). */
  notWaiting?: boolean;
  /** Since it last changed. */
  quietSeconds: number;
}

/** A session this program's hooks have reported. */
export function hookedNoReply(f: HookedFacts): NoReply | undefined {
  if (f.answerable) return undefined;
  if (f.status === 'DONE') return 'ended';
  if (f.status === 'WORKING') return 'working';
  if (!f.trusted) return 'no_trusted_device';
  // Its dialog is showing at the PC and nothing of ours holds it.
  if (f.status === 'PERMISSION' || f.status === 'QUESTION') return 'at_pc';
  if (f.notWaiting) return 'working';
  if (f.adapter !== 'claude-code') return 'at_pc';
  // It was listened for and is not now: the listener reached its limit, or the window was closed.
  if (f.listened) return f.quietSeconds >= LISTEN_LIMIT_SECONDS ? 'idle' : 'ended';
  // Chosen with `install-hooks --strategy block-...`: a stop is held only while the person is away.
  if (f.stopMode === 'block') return 'at_pc';
  // Old hooks held a stop for an hour themselves.
  if (f.stopMode === 'rewake') return 'needs_update';
  return f.quietSeconds < LISTENER_START_SECONDS ? undefined : 'needs_update';
}

export interface SeenFacts {
  adapter: AdapterId;
  status: SessionStatus;
  /** DashLamp's hooks have reported for it at some time. */
  hookedBefore: boolean;
  listenerAlive: boolean;
  quietSeconds: number;
}

/** A session listed only because Amberlight sees it. */
export function seenNoReply(f: SeenFacts): NoReply {
  if (f.adapter === 'browser') return 'chat_tab';
  if (!f.hookedBefore) return 'not_connected';
  if (f.status === 'WORKING') return 'working';
  if (f.listenerAlive) return 'not_listening';
  return f.quietSeconds >= LISTEN_LIMIT_SECONDS ? 'idle' : 'ended';
}
