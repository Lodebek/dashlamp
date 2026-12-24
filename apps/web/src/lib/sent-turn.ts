/**
 * Which turn of the conversation is the message just sent, so its status line sits under that
 * bubble and the message is shown once. Pure.
 */
import type { MergedTurn } from './conversation-merge';

export interface SentMessage {
  action: 'reply' | 'permission_allow' | 'permission_deny' | 'question_answer' | 'release';
  /** What was typed or picked, when this page knows it. */
  text?: string | undefined;
  /** Index of the last turn when it was sent; null when this page did not send it. */
  after: number | null;
  /** When the server took it (Unix seconds); null while it is still being signed. */
  sentAt: number | null;
}

/** The computer's clock and the server's need not agree to the second. */
const CLOCK_SLACK_S = 60;

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function sentTurn(turns: readonly MergedTurn[], sent: SentMessage): number | null {
  // Allow, Deny and "leave it" are not written into the conversation as words of yours.
  if (sent.action !== 'reply' && sent.action !== 'question_answer') return null;
  const later = turns.filter(
    ({ index, turn }) =>
      turn.who === 'you' && (sent.after !== null ? index > sent.after : sent.sentAt !== null && turn.at !== null && turn.at >= sent.sentAt - CLOCK_SLACK_S),
  );
  const text = squash(sent.text ?? '');
  const same = text ? later.find(({ turn }) => squash(turn.text) === text) : undefined;
  // The words can differ from what was sent (a secret hidden on the computer, answers written out).
  const found = same ?? later.find(({ turn }) => (sent.action === 'reply' ? !!turn.via : true));
  return found ? found.index : null;
}
