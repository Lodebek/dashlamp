import type { ReplyRejection } from './core';

/** Reasons the phone can show for a reply that did not reach the agent. */
export type RefusalReason =
  | ReplyRejection
  /** The PC has not checked in, so the reply could not be picked up. */
  | 'pc_offline'
  /** Someone answered first, at the desk or on another device. */
  | 'answered_elsewhere'
  /** The user sat back down; the desk prompt took over. */
  | 'back_at_desk'
  /** The PC never picked the reply up within its lifetime. */
  | 'not_collected';

export interface ReasonText {
  /** Finishes "Your PC did not accept this reply: ..." */
  what: string;
  /** One plain instruction. */
  next: string;
}

/**
 * The fixed list from story T2, in plain words. Every refusal the phone shows comes from here,
 * so the wording stays consistent and reviewable in one place.
 */
export const REASONS: Record<RefusalReason, ReasonText> = {
  malformed: { what: 'it was damaged on the way.', next: 'Send it again.' },
  unsupported_version: {
    what: 'the program on your PC is older than this app.',
    next: 'Update it on your PC, then send again.',
  },
  unknown_device: {
    what: 'it was not signed by a device your PC trusts.',
    next: 'Confirm this phone on your PC (Devices shows how), then send again.',
  },
  revoked_device: {
    what: 'this device was removed.',
    next: 'Pair it again from Devices if you still use it.',
  },
  bad_signature: {
    what: 'the signature did not match, so your PC treated it as forged.',
    next: 'Send it again from this phone. If it happens again, something between your phone and PC is changing replies.',
  },
  replayed: {
    what: 'this exact reply was already used.',
    next: 'Nothing to do. Your PC ignored the copy.',
  },
  not_yet_valid: {
    what: "your PC's clock is behind this phone's.",
    next: 'Check the time on your PC, then send again.',
  },
  expired: {
    what: 'it arrived after its 15 minutes were up.',
    next: 'Send a new reply.',
  },
  lifetime_too_long: {
    what: 'its time window was not valid.',
    next: "Check this phone's date and time, then send again.",
  },
  not_unlocked: {
    what: 'your PC had no recent fingerprint or face unlock from this device.',
    next: 'Close the app, open it and unlock, then send again.',
  },
  not_confirmed: {
    what: 'this step is high-risk and it did not carry your fingerprint or face for it.',
    next: 'Allow it again and confirm when asked.',
  },
  wrong_pc: {
    what: 'it was addressed to a different PC.',
    next: 'Open the session again and resend.',
  },
  no_such_wait: {
    what: 'the session moved on before your reply arrived.',
    next: 'Open it to see what it is doing now.',
  },
  action_not_allowed_for_wait: {
    what: 'that kind of answer does not fit what the session is waiting for.',
    next: 'Open it again. It may have asked something new.',
  },
  display_mismatch: {
    what: 'the request on your PC is not the one this phone showed you.',
    next: 'Refresh and read it again before answering. If it keeps happening, something between your phone and PC is changing what you see.',
  },
  incomplete_request: {
    what: 'part of the request was cut or hidden before it reached this phone, so it cannot be allowed from here.',
    next: 'Allow it at your desk, or deny it from here.',
  },
  payload_invalid: {
    what: 'the content was not accepted.',
    next: 'Shorten it and try again.',
  },
  pc_offline: {
    what: 'your PC is not reachable right now.',
    next: 'It will not be delivered until the PC is awake and its program is running.',
  },
  answered_elsewhere: {
    what: 'it was already answered somewhere else.',
    next: 'Nothing to do.',
  },
  back_at_desk: {
    what: 'you went back to your desk, so the desk took over.',
    next: 'Answer it at your desk.',
  },
  not_collected: {
    what: 'your PC did not pick it up in time.',
    next: 'Check that your PC is awake, then send a new reply.',
  },
};
