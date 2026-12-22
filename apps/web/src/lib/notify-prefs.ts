/** Helpers for this phone's notification choices (the shapes are in src/data/types.ts). Pure. */
import type { NotifyPrefs } from '@/data/types';

export const MAX_LISTED = 50;

export const DEFAULT_PREFS: NotifyPrefs = { level1: true, level2: true, atDesk: false, showQuestion: true, quiet: null, muted: [], watch: [] };

/** The time zone this browser is in, as an IANA name ("Europe/Paris"), or "UTC" if it will not say. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Adds or removes one session id from a list, newest kept if the list is full. */
export function toggleId(list: readonly string[], id: string, on: boolean): string[] {
  const rest = list.filter((x) => x !== id);
  return on ? [...rest, id].slice(-MAX_LISTED) : rest;
}

/** How one session notifies this phone. Exactly one at a time. */
export type SessionMode = 'watch' | 'normal' | 'quiet';

export const SESSION_MODES: ReadonlyArray<{ value: SessionMode; label: string; hint: string }> = [
  { value: 'watch', label: 'Watch', hint: 'Interrupts you the next time this session finishes or asks. Then returns to Normal.' },
  { value: 'normal', label: 'Normal', hint: 'Follows your notification settings.' },
  { value: 'quiet', label: 'Quiet', hint: 'Stays in the Queue. Sends nothing to this phone.' },
];

export function modeOf(p: NotifyPrefs, id: string): SessionMode {
  return p.watch.includes(id) ? 'watch' : p.muted.includes(id) ? 'quiet' : 'normal';
}

/** Sets the one choice for a session: picking one removes the other, and Normal removes both. */
export function withMode(p: NotifyPrefs, id: string, mode: SessionMode): NotifyPrefs {
  return { ...p, watch: toggleId(p.watch, id, mode === 'watch'), muted: toggleId(p.muted, id, mode === 'quiet') };
}

/** Quiet hours on with sensible defaults (22:00 to 07:00 here), or off. */
export function withQuiet(p: NotifyPrefs, on: boolean, tz = browserTimeZone()): NotifyPrefs {
  return { ...p, quiet: on ? (p.quiet ?? { start: '22:00', end: '07:00', tz }) : null };
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isHHMM = (v: string) => HHMM.test(v);

export function withQuietTime(p: NotifyPrefs, part: 'start' | 'end', value: string): NotifyPrefs {
  if (!p.quiet || !isHHMM(value)) return p;
  return { ...p, quiet: { ...p.quiet, [part]: value } };
}
