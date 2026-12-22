/**
 * Reading a result on the phone clears its unread mark (contract rule 3): the end of the session's
 * conversation must be on screen, with the page visible, for five unbroken seconds. This is the
 * timing, with nothing of the browser in it so it can be tested with a fake clock.
 *
 * Feed it the facts with update(); it calls onElapsed once when they have all been true for `ms`.
 * Any fact turning false cancels the wait and the next five seconds start from zero. After it has
 * fired it stays quiet until a fact turns false again or the key changes (a new finish to read).
 */
export const READ_AFTER_MS = 5000;

export interface ReadFacts {
  /** The sentinel after the last conversation turn is fully on screen. */
  endOnScreen: boolean;
  /** document.visibilityState === 'visible'. */
  pageVisible: boolean;
  /** Turns are loaded and the session is an unread finished one. */
  eligible: boolean;
  /** Identifies what would be marked (session and finish); a different key starts over. */
  key: string;
}

export interface ReadTimerOptions {
  onElapsed: (key: string) => void;
  ms?: number;
  /** Injectable for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface ReadTimer {
  update: (facts: ReadFacts) => void;
  dispose: () => void;
}

export function createReadTimer(opts: ReadTimerOptions): ReadTimer {
  const ms = opts.ms ?? READ_AFTER_MS;
  const set = opts.setTimer ?? ((fn, t) => setTimeout(fn, t));
  const clear = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let handle: unknown = null;
  let armedKey: string | null = null;
  let firedKey: string | null = null;

  const cancel = () => {
    if (handle !== null) clear(handle);
    handle = null;
    armedKey = null;
  };

  return {
    update(f) {
      const on = f.endOnScreen && f.pageVisible && f.eligible;
      if (!on) {
        cancel();
        firedKey = null; // a break: the next stretch counts afresh
        return;
      }
      if (firedKey === f.key) return;
      if (armedKey === f.key) return; // already counting for this one
      cancel();
      armedKey = f.key;
      const key = f.key;
      handle = set(() => {
        handle = null;
        armedKey = null;
        firedKey = key;
        opts.onElapsed(key);
      }, ms);
    },
    dispose: cancel,
  };
}
