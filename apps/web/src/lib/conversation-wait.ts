/**
 * What the page says while it waits for the PC to hand over a conversation, so the wait never
 * looks like a dead page. Plain words, in order of how long it has been:
 *
 *   at once      "Asking <PC> for this conversation…"
 *   after 4 s    how long it usually takes (measured in this tab, else a fair guess)
 *   after 12 s   that it is taking longer than usual, and why that might be
 *
 * If the server already believes the PC is off or asleep, that is said instead, at once.
 * Durations are numbers only; nothing about a conversation is kept here.
 */
import type { PcConnection } from '@/data/types';

/** After this many seconds the wait says how long it usually takes. */
export const SHOW_TYPICAL_AFTER_S = 4;
/** After this many seconds the wait says it is slower than usual. */
export const SHOW_SLOW_AFTER_S = 12;

const recent: number[] = [];

/** Remembers how long a conversation took to arrive, in milliseconds. Kept in memory for this tab only. */
export function noteArrival(ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  recent.push(ms);
  while (recent.length > 5) recent.shift();
}

/** The middle of the last few waits, in whole seconds (at least 1), or null before there are any. */
export function typicalSeconds(): number | null {
  if (recent.length === 0) return null;
  const sorted = [...recent].sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)]!;
  return Math.max(1, Math.round(mid / 1000));
}

/** For tests: forget the waits seen so far. */
export function resetArrivalsForTests(): void {
  recent.length = 0;
}

export interface WaitNote {
  /** What is happening, in one line. */
  headline: string;
  /** A second line once the wait is no longer short; null before then. */
  detail: string | null;
  /** True once the wait is longer than is usual and the page should say so. */
  slow: boolean;
  /** True when the PC is believed to be off or asleep. */
  offline: boolean;
}

export function waitNote(input: { elapsedSeconds: number; pcName: string; connection: PcConnection | undefined; typical?: number | null }): WaitNote {
  const { elapsedSeconds: s, pcName } = input;
  const typical = input.typical === undefined ? typicalSeconds() : input.typical;
  if (input.connection === 'unreachable' || input.connection === 'never_synced') {
    return {
      headline: `${pcName} is offline, so the conversation cannot be read right now.`,
      detail: `It will show here if ${pcName} comes back while this page is open. Its last message is shown on this page.`,
      slow: false,
      offline: true,
    };
  }
  const headline = `Asking ${pcName} for this conversation…`;
  if (s < SHOW_TYPICAL_AFTER_S) return { headline, detail: null, slow: false, offline: false };
  if (s < SHOW_SLOW_AFTER_S) {
    const usual = typical !== null && typical !== undefined ? `about ${typical} ${typical === 1 ? 'second' : 'seconds'}` : 'a few seconds, sometimes up to 15';
    return { headline, detail: `This usually takes ${usual}.`, slow: false, offline: false };
  }
  return {
    headline,
    detail: `Taking longer than usual (${s} seconds). ${pcName} may be busy or asleep. Still trying.`,
    slow: true,
    offline: false,
  };
}
