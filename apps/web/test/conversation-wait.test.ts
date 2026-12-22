/**
 * What the page says while a conversation is on its way: never silence, and the PC's being off is
 * said at once.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { noteArrival, resetArrivalsForTests, typicalSeconds, waitNote } from '../src/lib/conversation-wait';

beforeEach(() => resetArrivalsForTests());

describe('the wait note', () => {
  it('says at once what is happening and who is being asked', () => {
    const n = waitNote({ elapsedSeconds: 0, pcName: 'Desk PC', connection: 'online' });
    expect(n.headline).toBe('Asking Desk PC for this conversation…');
    expect(n.detail).toBeNull();
    expect(n.slow).toBe(false);
  });

  it('says how long it usually takes once the wait is no longer short', () => {
    expect(waitNote({ elapsedSeconds: 3, pcName: 'Desk PC', connection: 'online' }).detail).toBeNull();
    const n = waitNote({ elapsedSeconds: 4, pcName: 'Desk PC', connection: 'online' });
    expect(n.detail).toMatch(/usually takes a few seconds/);
    expect(n.slow).toBe(false);
  });

  it('uses the waits this tab has seen, in whole seconds', () => {
    noteArrival(2400);
    noteArrival(7000);
    noteArrival(3100);
    expect(typicalSeconds()).toBe(3);
    expect(waitNote({ elapsedSeconds: 5, pcName: 'Desk PC', connection: 'online' }).detail).toBe('This usually takes about 3 seconds.');
    resetArrivalsForTests();
    noteArrival(400);
    expect(waitNote({ elapsedSeconds: 5, pcName: 'Desk PC', connection: 'online' }).detail).toBe('This usually takes about 1 second.');
  });

  it('ignores a time that is not a time', () => {
    noteArrival(NaN);
    noteArrival(-5);
    expect(typicalSeconds()).toBeNull();
  });

  it('says plainly when it is slower than usual', () => {
    const n = waitNote({ elapsedSeconds: 20, pcName: 'Desk PC', connection: 'online', typical: 3 });
    expect(n.slow).toBe(true);
    expect(n.detail).toMatch(/longer than usual/);
    expect(n.detail).toMatch(/20 seconds/);
  });

  it('says at once that the PC is offline, with no spinner talk', () => {
    for (const connection of ['unreachable', 'never_synced'] as const) {
      const n = waitNote({ elapsedSeconds: 0, pcName: 'Desk PC', connection });
      expect(n.offline).toBe(true);
      expect(n.headline).toBe('Desk PC is offline, so the conversation cannot be read right now.');
      expect(n.headline).not.toMatch(/Asking/);
    }
  });

  it('keeps asking while the server is only checking whether the PC is there', () => {
    expect(waitNote({ elapsedSeconds: 1, pcName: 'Desk PC', connection: 'checking' }).offline).toBe(false);
  });
});
