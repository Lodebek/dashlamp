import type { SessionStatus, WaitSnapshot } from './core';
import type { IconName } from '@/components/ui/icons';

export type Tone = 'amber' | 'green' | 'red' | 'blue' | 'neutral' | 'accent';
export type QueueGroup = 'needs' | 'working' | 'idle' | 'done';

export interface StatusMeta {
  label: string;
  /** Longer phrase for screen readers and detail pages. */
  description: string;
  tone: Tone;
  icon: IconName;
  group: QueueGroup;
}

export const STATUS: Record<SessionStatus, StatusMeta> = {
  NEEDS_YOU: {
    label: 'Needs you',
    description: 'Stopped and asked you something',
    tone: 'amber',
    icon: 'reply',
    group: 'needs',
  },
  PERMISSION: {
    label: 'Wants permission',
    description: 'Waiting for you to allow or deny an action',
    tone: 'amber',
    icon: 'shield',
    group: 'needs',
  },
  QUESTION: {
    label: 'Has a question',
    description: 'Asked a question with choices',
    tone: 'amber',
    icon: 'help',
    group: 'needs',
  },
  WORKING: {
    label: 'Working',
    description: 'Working, nothing needed from you',
    tone: 'green',
    icon: 'activity',
    group: 'working',
  },
  UNRESPONSIVE: {
    label: 'No signal',
    description: 'Was working, but nothing has been heard from it for a while',
    tone: 'neutral',
    icon: 'signalOff',
    group: 'working',
  },
  IDLE: {
    label: 'Idle',
    description: 'Finished its turn and asked nothing',
    tone: 'neutral',
    icon: 'pause',
    group: 'idle',
  },
  DONE: {
    label: 'Done',
    description: 'Session ended',
    tone: 'neutral',
    icon: 'check',
    group: 'done',
  },
};

/** The one line under "It is asking", in plain words. */
export function askingSummary(wait: WaitSnapshot): string {
  if (wait.kind === 'permission') {
    const tool = wait.detail.tool ?? 'a tool';
    return tool.toLowerCase() === 'bash' || tool.toLowerCase() === 'powershell'
      ? 'Permission to run a command'
      : `Permission to use ${tool}`;
  }
  if (wait.kind === 'question') {
    const q = wait.detail.questions?.[0];
    return q?.question ?? 'A question with choices';
  }
  return lastQuestion(wait.assistant_excerpt) ?? 'It finished and is waiting for your next instruction';
}

/** The last sentence that ends in a question mark, if the agent asked one. */
export function lastQuestion(text: string): string | null {
  const trimmed = text.trim();
  const paragraphs = trimmed.split(/\n\s*\n/);
  for (let i = paragraphs.length - 1; i >= Math.max(0, paragraphs.length - 2); i--) {
    const p = paragraphs[i]?.replace(/```[\s\S]*?```/g, '').trim() ?? '';
    const sentences = p.match(/[^.!?\n]+\?/g);
    if (sentences && sentences.length) return sentences[sentences.length - 1]!.trim();
  }
  return null;
}

/**
 * Patterns that make an action worth a second look before allowing it from a phone (story A3).
 * This is a label to slow the reader down, not a security control: the PC decides what runs.
 */
const RISKY: Array<[RegExp, string]> = [
  [/\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b|\bRemove-Item\b.*-Recurse/i, 'Deletes files and folders without asking'],
  [/\bgit\s+push\b.*(--force|-f\b)|\bgit\s+reset\s+--hard\b/i, 'Rewrites git history'],
  [/\bfilter-(repo|branch)\b/i, 'Rewrites git history'],
  [/\b(drop\s+(table|database)|truncate\s+table)\b/i, 'Deletes database data'],
  [/\bcurl\b.*\|\s*(ba)?sh\b|\biwr\b.*\|\s*iex\b/i, 'Downloads and runs a script'],
  [/\b(aws|gcloud|az)\s+.*\b(delete|destroy|rm)\b|\bterraform\s+destroy\b/i, 'Deletes cloud resources'],
  [/\b(npm|pnpm|yarn)\s+publish\b/i, 'Publishes a package'],
  [/\.env\b|credentials|secret|id_rsa/i, 'Touches credentials'],
];

export function riskOf(command: string | undefined): string | null {
  if (!command) return null;
  for (const [re, reason] of RISKY) if (re.test(command)) return reason;
  return null;
}

/** Best-effort check for something that looks like a key in what the user is about to send. */
export function looksLikeSecret(text: string): boolean {
  return /\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)|\b[A-Za-z0-9+/_-]{40,}\b/.test(
    text,
  );
}
