/**
 * A phone's saved notification preferences: reading what is stored, checking what a page sends,
 * and the quiet-hours test. Plain settings; nothing here is ever sent to a PC.
 */
import type { NotifyPrefs } from '../api-types.js';

export const MAX_MUTED = 50;
export const MAX_WATCHED = 50;

export const DEFAULT_PREFS: NotifyPrefs = { level1: true, level2: true, atDesk: false, showQuestion: true, quiet: null, muted: [], watch: [] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Strict: what a page sends. Returns the cleaned preferences, or a sentence saying what is wrong. */
export function checkPrefs(x: unknown): { ok: true; prefs: NotifyPrefs } | { ok: false; problem: string } {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return { ok: false, problem: 'The preferences must be an object.' };
  const o = x as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!['level1', 'level2', 'atDesk', 'showQuestion', 'quiet', 'muted', 'watch'].includes(k)) return { ok: false, problem: 'Unknown preference.' };
  if (typeof o['level1'] !== 'boolean' || typeof o['level2'] !== 'boolean') return { ok: false, problem: 'level1 and level2 must be true or false.' };
  // Optional, so a page from before this setting existed can still save; it reads as off.
  if (o['atDesk'] !== undefined && typeof o['atDesk'] !== 'boolean') return { ok: false, problem: 'atDesk must be true or false.' };
  if (o['showQuestion'] !== undefined && typeof o['showQuestion'] !== 'boolean') return { ok: false, problem: 'showQuestion must be true or false.' };
  let quiet: NotifyPrefs['quiet'] = null;
  if (o['quiet'] !== null) {
    const q = o['quiet'] as Record<string, unknown> | undefined;
    if (!q || typeof q !== 'object' || Array.isArray(q) || typeof q['start'] !== 'string' || typeof q['end'] !== 'string' || !CLOCK.test(q['start']) || !CLOCK.test(q['end'])) {
      return { ok: false, problem: 'Quiet hours need a start and an end as HH:MM.' };
    }
    if (!validTimeZone(q['tz'])) return { ok: false, problem: 'Quiet hours need a known time zone.' };
    quiet = { start: q['start'], end: q['end'], tz: q['tz'] };
  }
  const ids = (v: unknown, max: number, what: string): string[] | string => {
    if (!Array.isArray(v) || v.length > max || !v.every((i): i is string => typeof i === 'string' && UUID.test(i))) return `${what} must be a list of at most ${max} sessions.`;
    return [...new Set(v)];
  };
  const muted = ids(o['muted'], MAX_MUTED, 'muted');
  if (typeof muted === 'string') return { ok: false, problem: muted };
  const watch = ids(o['watch'], MAX_WATCHED, 'watch');
  if (typeof watch === 'string') return { ok: false, problem: watch };
  // One choice per session: a session being watched is not quiet.
  return { ok: true, prefs: { level1: o['level1'], level2: o['level2'], atDesk: o['atDesk'] === true, showQuestion: o['showQuestion'] !== false, quiet, muted: muted.filter((i) => !watch.includes(i)), watch } };
}

/** Lenient: what is stored (possibly '{}' or damaged). Anything unusable falls back to the default for that member. */
export function readPrefs(stored: unknown): NotifyPrefs {
  const o = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((i): i is string => typeof i === 'string' && UUID.test(i)) : []);
  const q = o['quiet'] as Record<string, unknown> | null | undefined;
  const quiet =
    q && typeof q === 'object' && typeof q['start'] === 'string' && typeof q['end'] === 'string' && CLOCK.test(q['start']) && CLOCK.test(q['end']) && validTimeZone(q['tz'])
      ? { start: q['start'], end: q['end'], tz: q['tz'] as string }
      : null;
  const watch = list(o['watch']);
  return {
    level1: typeof o['level1'] === 'boolean' ? o['level1'] : true,
    level2: typeof o['level2'] === 'boolean' ? o['level2'] : true,
    atDesk: o['atDesk'] === true,
    showQuestion: o['showQuestion'] !== false,
    quiet,
    // A watch wins over a quiet choice stored before the two became one.
    muted: list(o['muted']).filter((i) => !watch.includes(i)),
    watch,
  };
}

const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** Minutes since midnight on `tz`'s clock at `nowSec`. */
export function minutesInZone(nowSec: number, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(nowSec * 1000));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  return (get('hour') % 24) * 60 + get('minute');
}

/** Is it inside the quiet hours (start inclusive, end exclusive; start later than end means overnight; equal means never)? */
export function inQuietHours(q: NotifyPrefs['quiet'], nowSec: number): boolean {
  if (!q) return false;
  const s = minutes(q.start);
  const e = minutes(q.end);
  if (s === e) return false;
  const m = minutesInZone(nowSec, q.tz);
  return s < e ? m >= s && m < e : m >= s || m < e;
}
