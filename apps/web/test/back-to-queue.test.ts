import { describe, expect, it } from 'vitest';
import { moveStep, startMove } from '@/lib/back-to-queue';

describe('putting the Queue under the first page', () => {
  it('is moving, so taking no input, from the first page until that page is back', () => {
    const start = startMove(true, '/app/devices', '/app/devices?x=1');
    expect(start).not.toBeNull();
    // Still on the first mount, which is about to be thrown away.
    const waiting = moveStep(start, '/app/devices');
    expect(waiting).toEqual({ move: start });
    const under = moveStep(waiting.move, '/app');
    expect(under.push).toBe('/app/devices?x=1');
    expect(under.move).not.toBeNull();
    // The Queue is still shown while the way forward loads; nothing is pushed twice.
    const still = moveStep(under.move, '/app');
    expect(still).toEqual({ move: under.move });
    expect(moveStep(still.move, '/app/devices')).toEqual({ move: null });
  });

  it('does nothing for a tab that opens on the Queue, or has shown an app page before', () => {
    expect(startMove(true, '/app', '/app')).toBeNull();
    expect(startMove(false, '/app/devices', '/app/devices')).toBeNull();
  });

  it('gives up if another page is shown instead of the Queue', () => {
    expect(moveStep(startMove(true, '/app/devices', '/app/devices'), '/app/rules')).toEqual({ move: null });
  });
});
