/**
 * "Someone is looking" is sent only while the page is on screen and has been touched lately, so a
 * background tab or a phone left on a table lets the hosted database sleep.
 */
import { describe, expect, it } from 'vitest';
import { ACTIVE_FOR_MS, BEAT_EVERY_MS, beatDue, startPresence } from '../src/lib/presence';

describe('when a beat is due', () => {
  const base = { visible: true, now: 1_000_000, lastTouchAt: 1_000_000, lastBeatAt: null as number | null };
  it('beats at once for a page that was just opened', () => {
    expect(beatDue(base)).toBe(true);
  });
  it('never beats from a tab that is not on screen', () => {
    expect(beatDue({ ...base, visible: false })).toBe(false);
  });
  it('waits half a minute between beats', () => {
    expect(beatDue({ ...base, now: base.now + BEAT_EVERY_MS - 1, lastBeatAt: base.now })).toBe(false);
    expect(beatDue({ ...base, now: base.now + BEAT_EVERY_MS, lastBeatAt: base.now })).toBe(true);
  });
  it('stops when nothing has been touched for half a minute', () => {
    expect(beatDue({ ...base, now: base.now + ACTIVE_FOR_MS, lastBeatAt: base.now })).toBe(true);
    expect(beatDue({ ...base, now: base.now + ACTIVE_FOR_MS + 1, lastBeatAt: base.now })).toBe(false);
  });
});

describe('the reporter', () => {
  function rig() {
    let now = 5_000_000;
    let visible = true;
    const sent: number[] = [];
    let tick: () => void = () => undefined;
    let cancelled = false;
    const p = startPresence(
      {
        now: () => now,
        visible: () => visible,
        send: async () => void sent.push(now),
      },
      (fn) => {
        tick = fn;
        return () => void (cancelled = true);
      },
    );
    return {
      p,
      sent,
      cancelled: () => cancelled,
      advance(ms: number) {
        now += ms;
        tick();
      },
      hide: () => void (visible = false),
      show: () => void (visible = true),
    };
  }

  it('says so when opened, then every half minute while touched', () => {
    const r = rig();
    expect(r.sent).toHaveLength(1);
    r.advance(10_000);
    r.p.touch();
    expect(r.sent).toHaveLength(1);
    r.advance(25_000);
    expect(r.sent).toHaveLength(2);
  });

  it('goes quiet when left alone, and starts again on the next touch', () => {
    const r = rig();
    for (let i = 0; i < 40; i++) r.advance(5_000); // 200 s untouched
    const quiet = r.sent.length;
    expect(quiet).toBeLessThanOrEqual(2);
    r.advance(60_000);
    expect(r.sent).toHaveLength(quiet);
    r.p.touch();
    expect(r.sent).toHaveLength(quiet + 1);
  });

  it('sends nothing from a background tab, and speaks up when it comes back', () => {
    const r = rig();
    r.hide();
    r.advance(60_000);
    r.advance(60_000);
    expect(r.sent).toHaveLength(1);
    r.show();
    r.p.touch();
    expect(r.sent).toHaveLength(2);
  });

  it('stops its timer when told to', () => {
    const r = rig();
    r.p.stop();
    expect(r.cancelled()).toBe(true);
    const n = r.sent.length;
    r.advance(60_000);
    r.p.touch();
    expect(r.sent).toHaveLength(n);
  });
});
