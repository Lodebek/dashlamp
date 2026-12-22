/**
 * Keeps answers to repeated reads of the same thing in order.
 *
 * A page reads its data again whenever something changes, so two reads can be on their way at
 * once. They do not always answer in the order they were asked: if the earlier one answers last,
 * taking it would put older data back on screen, and nothing would correct it until the next
 * change (found December 20: a session's second question did not appear for a minute).
 *
 * So each read takes a number when it starts, and its answer is used only if no later-started
 * read has already been used.
 */
export interface ReadOrder {
  /** Call when a read starts; keep the number. */
  begin(): number;
  /** Call when that read answers (or fails): true if its outcome should be used. */
  accept(id: number): boolean;
}

export function readOrder(): ReadOrder {
  let started = 0;
  let used = 0;
  return {
    begin: () => ++started,
    accept(id) {
      if (id <= used) return false;
      used = id;
      return true;
    },
  };
}

/**
 * A signal that gives up on a read after `ms`, where the browser can make one. A request that
 * never answers (a phone moving between Wi-Fi and mobile data) must not be waited on for ever.
 */
export function giveUpAfter(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;
}
