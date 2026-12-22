import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, isHHMM, MAX_LISTED, modeOf, toggleId, withMode, withQuiet, withQuietTime } from '../src/lib/notify-prefs';

describe('notification choices', () => {
  it('starts with both levels on, no quiet hours, nothing muted or watched', () => {
    expect(DEFAULT_PREFS).toEqual({ level1: true, level2: true, atDesk: false, showQuestion: true, quiet: null, muted: [], watch: [] });
  });

  it('a session is Watch, Normal or Quiet: exactly one, and choosing one removes the other', () => {
    expect(modeOf(DEFAULT_PREFS, 's1')).toBe('normal');
    const q = withMode(DEFAULT_PREFS, 's1', 'quiet');
    expect(modeOf(q, 's1')).toBe('quiet');
    expect(q.muted).toEqual(['s1']);
    const w = withMode(q, 's1', 'watch');
    expect(modeOf(w, 's1')).toBe('watch');
    expect(w.muted).toEqual([]);
    expect(w.watch).toEqual(['s1']);
    const n = withMode(w, 's1', 'normal');
    expect(n.watch).toEqual([]);
    expect(n.muted).toEqual([]);
    // Other sessions are untouched, and nothing is changed in place.
    const two = withMode(withMode(DEFAULT_PREFS, 'a', 'quiet'), 'b', 'watch');
    expect(modeOf(two, 'a')).toBe('quiet');
    expect(modeOf(two, 'b')).toBe('watch');
    expect(DEFAULT_PREFS.muted).toEqual([]);
  });

  it('if an old save has both, a watch wins', () => {
    expect(modeOf({ ...DEFAULT_PREFS, muted: ['x'], watch: ['x'] }, 'x')).toBe('watch');
  });

  it('keeps at most 50, dropping the oldest', () => {
    const full = Array.from({ length: MAX_LISTED }, (_, i) => 's' + i);
    const next = toggleId(full, 'new', true);
    expect(next).toHaveLength(MAX_LISTED);
    expect(next[0]).toBe('s1');
    expect(next.at(-1)).toBe('new');
  });

  it('quiet hours: on with defaults and the time zone, edited by valid times only, off again', () => {
    const on = withQuiet(DEFAULT_PREFS, true, 'Europe/Paris');
    expect(on.quiet).toEqual({ start: '22:00', end: '07:00', tz: 'Europe/Paris' });
    expect(withQuietTime(on, 'start', '23:30').quiet?.start).toBe('23:30');
    expect(withQuietTime(on, 'end', '').quiet?.end).toBe('07:00');
    expect(withQuietTime(on, 'end', '7:5').quiet?.end).toBe('07:00');
    expect(withQuietTime(DEFAULT_PREFS, 'end', '06:00')).toBe(DEFAULT_PREFS);
    expect(withQuiet(on, false).quiet).toBeNull();
    expect(withQuiet(on, true, 'Asia/Tokyo').quiet?.tz).toBe('Europe/Paris'); // an existing zone is kept
    expect(isHHMM('00:00') && isHHMM('23:59') && !isHHMM('24:00')).toBe(true);
  });
});
