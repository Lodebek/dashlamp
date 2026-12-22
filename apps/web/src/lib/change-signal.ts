/**
 * "Has anything changed?" without asking the database.
 *
 * The hosted database sleeps after five minutes without a request and is only paid for while
 * awake. A page that re-read the queue every five seconds kept it awake for as long as the tab was
 * visible. So the server keeps one whole number per account, the change counter, which goes up
 * whenever something changes that a page would show, and the web app serves it from its own cache
 * at /api/v1/mark/<key>. That read costs no database time.
 *
 * This module reads the cached number every few seconds while the tab is visible and tells the
 * page's data hooks (src/lib/use-resource.ts) when it has moved. They read the real data then,
 * and only then.
 *
 * The number is a hint. It decides when to look, never what is shown. Because a cache can be
 * wrong, the module checks it against the number that comes with every real read of the queue: if
 * the cached copy stays behind that for long, or the route is not there, it gives up and the data
 * hooks go back to reading on a timer.
 */
import { giveUpAfter } from './read-order';

/** Sent with every API call: the last cached counter this page read, so the server can tell its cache is behind. */
export const MARK_HEADER = 'x-dashlamp-mark';

/** How often the cached counter is read while the tab is visible. */
export const COUNTER_POLL_MS = 3000;
/** How long the cached counter may stay behind a real read before it is called broken. */
const STALE_AFTER_MS = 20_000;
/** How long one read of the cached counter may take. A read that never answered would otherwise stop all later ones. */
const LOOK_TIMEOUT_MS = 8_000;

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

interface State {
  key: string | null;
  /** The highest counter a real read of the data has covered. */
  covered: number | null;
  /** The last cached counter read. */
  seen: number | null;
  /** The highest counter the listeners have been told about, and when. */
  announced: number | null;
  announcedAt: number;
  behindSince: number | null;
  /** Set when the counter cannot be used; the data hooks poll on a timer again. */
  broken: 'no_counter' | 'stale' | null;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
  reading: boolean;
  fetcher: Fetcher | null;
}

const s: State = {
  key: null,
  covered: null,
  seen: null,
  announced: null,
  announcedAt: 0,
  behindSince: null,
  broken: null,
  listeners: new Set(),
  timer: null,
  reading: false,
  fetcher: null,
};

const KEY_SHAPE = /^[A-Za-z0-9_-]{1,200}\.[0-9a-f]{32}$/;
const wholeNumber = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** A real read of the queue came back: where the counter stood then, and the key for its cached copy. */
export function noteMark(mark: unknown, key: unknown): void {
  if (!wholeNumber(mark) || typeof key !== 'string' || !KEY_SHAPE.test(key)) return;
  if (s.key !== key) {
    // Another account signed in on this tab: nothing known about the old one applies.
    s.key = key;
    s.covered = null;
    s.seen = null;
    s.announced = null;
    s.behindSince = null;
    s.broken = null;
  }
  if (s.covered === null || mark > s.covered) s.covered = mark;
  sync();
}

/** The value for the x-dashlamp-mark header, or null when nothing has been read yet. */
export function seenMark(): number | null {
  return s.seen;
}

/** True while changes are being noticed through the counter, so a data hook need not poll. */
export function counterOn(): boolean {
  return s.key !== null && s.broken === null;
}

/** Why the counter is not in use, for anyone who wants to show or log it. */
export function counterProblem(): 'no_counter' | 'stale' | null {
  return s.broken;
}

/**
 * Goes up each time the listeners are told of a change. A read that started under an earlier
 * value may predate that change, so it must not be handed to someone who asked after it
 * (src/data/api.ts shares one queue request among everyone who asks at once).
 */
let tellings = 0;
export function changeSeq(): number {
  return tellings;
}

function tell(): void {
  tellings++;
  for (const fn of [...s.listeners]) fn();
}

/** Calls `fn` whenever the counter shows something new. Returns the function that stops it. */
export function onChange(fn: () => void): () => void {
  s.listeners.add(fn);
  watchVisibility();
  sync();
  return () => {
    s.listeners.delete(fn);
    sync();
  };
}

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}

/** Starts or stops the timer to match: someone is listening, the tab is visible, the counter is usable. */
function sync(): void {
  const want = s.listeners.size > 0 && counterOn() && visible();
  if (want && s.timer === null) {
    s.timer = setInterval(() => void look(), COUNTER_POLL_MS);
  } else if (!want && s.timer !== null) {
    clearInterval(s.timer);
    s.timer = null;
  }
}

let watchingVisibility = false;
/** Importing this module does nothing; the tab's visibility is only watched once someone listens. */
function watchVisibility(): void {
  if (watchingVisibility || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  watchingVisibility = true;
  document.addEventListener('visibilitychange', () => {
    sync();
    // Back in view: look at once. (The data hooks also re-read on their own when a tab returns.)
    if (visible()) void look();
  });
}

function giveUp(why: 'no_counter' | 'stale'): void {
  s.broken = why;
  sync();
  // The hooks decide on their next tick that they are polling again; tell them now as well, so
  // nothing that changed during the gap is missed.
  tell();
}

/** One read of the cached counter. Exported for tests; the timer calls it. */
export async function look(): Promise<void> {
  if (s.reading || s.key === null || s.broken !== null) return;
  s.reading = true;
  const key = s.key;
  try {
    const doFetch = s.fetcher ?? ((url: string, init: RequestInit) => fetch(url, init));
    // No cookie is sent: the key is the permission, and all it permits is reading one number.
    const res = await doFetch(`/api/v1/mark/${key}`, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: giveUpAfter(LOOK_TIMEOUT_MS),
    });
    if (s.key !== key) return;
    if (res.status === 404) return giveUp('no_counter');
    if (!res.ok) return; // a passing failure: try again at the next tick
    const body: unknown = await res.json().catch(() => null);
    const mark = typeof body === 'object' && body !== null ? (body as { mark?: unknown }).mark : null;
    if (!wholeNumber(mark)) return;
    // The listeners are told whenever the cached number has moved since the last look, and once
    // on the first look. "The queue read already covers this value" is not a reason to stay
    // quiet: the queue is one of several things a page shows, and another of them (a session's
    // own detail) may have been read a moment before the change that the queue read then
    // counted. Telling everyone costs one extra read; staying quiet could leave a page stale.
    const moved = s.seen === null || mark > s.seen;
    s.seen = mark;
    const covered = s.covered ?? -1;
    // Told again if a real read still has not covered the value a little later (the read failed,
    // or it was already on its way when the change happened).
    const overdue = mark > covered && Date.now() - s.announcedAt >= 2 * COUNTER_POLL_MS;
    if (moved || overdue) {
      s.announced = mark;
      s.announcedAt = Date.now();
      tell();
    }
    if (mark < covered) {
      // The cache has not caught up with something a real read already showed. Normal for a moment.
      s.behindSince ??= Date.now();
      if (Date.now() - s.behindSince >= STALE_AFTER_MS) giveUp('stale');
    } else {
      s.behindSince = null;
    }
  } catch {
    // Offline or blocked: the next tick tries again.
  } finally {
    s.reading = false;
  }
}

/** Tests only: start from nothing, optionally with a stand-in for fetch. */
export function resetChangeSignalForTests(fetcher: Fetcher | null = null): void {
  if (s.timer !== null) clearInterval(s.timer);
  Object.assign(s, { key: null, covered: null, seen: null, announced: null, announcedAt: 0, behindSince: null, broken: null, timer: null, reading: false, fetcher });
  s.listeners.clear();
}
