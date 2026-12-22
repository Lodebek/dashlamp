/**
 * Telling the server that a person is looking at the page, so the PC checks for news more often.
 *
 * The PC does not sync on a timer; it watches a cheap counter, once every ten seconds when it has
 * nothing to do. That is too slow for someone who has just opened a session and is waiting to read
 * it. While a page is on screen and its person has touched it lately, this sends "someone is
 * looking" every half minute (POST /api/v1/me/looking). The server raises the counter once and the
 * PC looks every two seconds until the looking stops. See packages/server/src/data/marks.ts.
 *
 * What counts as looking: the tab is visible AND something was touched, scrolled or typed in the
 * last half minute (opening the page counts). A tab in the background, or a phone left
 * on a table showing the Queue, sends nothing, so the hosted database is free to sleep.
 *
 * Nothing here can make the PC do anything. The only effect is how often it checks the counter.
 */

/** How often a looked-at page says so. The server writes at most once a minute whatever this is. */
export const BEAT_EVERY_MS = 30_000;
/**
 * How long after the last touch the page still counts as looked at. Short on purpose: each beat
 * wakes the hosted database, so a page that is merely open must go quiet quickly. A touch is
 * followed by 90 seconds of fast checking on the PC (the server's side of this), so opening a
 * session within a minute and a half of touching the Queue is fast.
 */
export const ACTIVE_FOR_MS = 30_000;

export interface PresenceEnv {
  now: () => number;
  visible: () => boolean;
  /** Says "someone is looking". Failures are the caller's to ignore. */
  send: () => Promise<unknown>;
}

/** Should a beat be sent now? */
export function beatDue(env: { visible: boolean; now: number; lastTouchAt: number; lastBeatAt: number | null }): boolean {
  if (!env.visible) return false;
  if (env.now - env.lastTouchAt > ACTIVE_FOR_MS) return false;
  return env.lastBeatAt === null || env.now - env.lastBeatAt >= BEAT_EVERY_MS;
}

export interface Presence {
  /** Something was touched, scrolled or typed, or the page came into view. */
  touch(): void;
  /** Checks whether a beat is due and sends it. Called by the timer; exported for tests. */
  check(): void;
  stop(): void;
}

/**
 * Starts reporting. `schedule` is how the page asks to be called every few seconds (setInterval in
 * the browser); it returns the function that cancels it.
 */
export function startPresence(env: PresenceEnv, schedule: (fn: () => void, ms: number) => () => void): Presence {
  let lastTouchAt = env.now();
  let lastBeatAt: number | null = null;
  let stopped = false;
  const check = () => {
    if (stopped) return;
    const now = env.now();
    if (!beatDue({ visible: env.visible(), now, lastTouchAt, lastBeatAt })) return;
    lastBeatAt = now;
    void env.send().catch(() => undefined);
  };
  // A cheap local check every five seconds; the beat itself goes out at most every half minute.
  const cancel = schedule(check, 5_000);
  check();
  return {
    touch() {
      lastTouchAt = env.now();
      check();
    },
    check,
    stop() {
      stopped = true;
      cancel();
    },
  };
}
