/**
 * The one sentence for a session that cannot be answered from this device. The computer says which
 * case applies (companion/src/no-reply.ts); this only words it.
 */
import type { NoReply, SessionStatus } from '@/lib/core';

export interface NoReplyWords {
  /** Only where the case has a name of its own. */
  heading?: string;
  text: string;
  /** Where the one thing to do is a page of this app. */
  link?: { href: string; label: string };
}

export function noReplyWords(reason: NoReply | undefined, pc: string, status: SessionStatus): NoReplyWords {
  switch (reason ?? (status === 'WORKING' ? 'working' : status === 'DONE' ? 'ended' : undefined)) {
    case 'not_connected':
      return {
        heading: 'Not connected yet',
        text: `This session is listed because Amberlight on ${pc} can see it, but DashLamp is not connected to it, so it can only be answered at ${pc}. To connect your sessions, run \`dashlamp setup\` on ${pc}, then reload this session's window.`,
      };
    case 'ended':
      return { text: `This session has ended on ${pc}.` };
    case 'idle':
      return { text: `This session has been idle for more than 7 days, so ${pc} stopped listening for it. Send it a message at ${pc} to wake it.` };
    case 'needs_update':
      return { text: `DashLamp on ${pc} needs updating for this session. Run \`dashlamp setup\` on ${pc}, then reload this session's window.` };
    case 'working':
      return { text: 'It is working. You can answer when it stops.' };
    case 'at_pc':
      return { text: 'You went back to your desk, so it is answered there.' };
    case 'not_listening':
      return { text: `${pc} is not listening for this session right now. Send it a message at ${pc} to wake it.` };
    case 'no_trusted_device':
      return { text: `${pc} does not trust a device yet.`, link: { href: '/app/devices', label: 'Confirm this device' } };
    case 'chat_tab':
      return { text: `This is a browser chat, so it is answered on ${pc}.` };
    default:
      // A computer whose DashLamp program is from before it gave reasons.
      return { text: `This session can only be answered at ${pc}.` };
  }
}

/** Cases that stay true whether or not the computer can be reached just now. */
export const holdsWhenAway = (reason: NoReply | undefined): boolean => reason === 'not_connected' || reason === 'chat_tab' || reason === 'ended';
