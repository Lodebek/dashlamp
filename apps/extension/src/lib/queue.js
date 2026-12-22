/**
 * Reads the person's queue from their own DashLamp site and keeps only what the light shows.
 *
 * One request: GET <site>/api/v1/me/queue, with the browser's own sign-in cookie for that site
 * (the extension holds a host permission for that one origin). It names itself in
 * `x-dashlamp-client` instead of sending the web app's page version, which a store-installed
 * extension cannot keep up with; the site lets exactly this read through (apps/web
 * src/lib/page-version.ts, fromToolbarLight). Nothing is ever sent but that request.
 *
 * The answer also carries what each session asked (question text, commands). None of that is kept
 * or shown here: only titles, project and PC names, status and times.
 */

export const CLIENT_HEADER = 'x-dashlamp-client';
export const CLIENT_NAME = 'light/1';

/** The site's own rule (apps/web src/data/api.ts PC_QUIET_AFTER_S): a PC silent this long is not reachable. */
const PC_QUIET_AFTER_S = 600;
/** Session statuses that mean "waiting on the person" (apps/web src/lib/status.ts, group 'needs'). */
const NEEDS = new Set(['NEEDS_YOU', 'PERMISSION', 'QUESTION']);
/** A fetch from an extension service worker is stopped by the browser after 30 s; give up before. */
const TIMEOUT_MS = 15_000;

/** The kind of wait, in the web app's own words (STATUS labels). */
export const KIND_LABEL = /** @type {const} */ ({
  NEEDS_YOU: 'Needs you',
  PERMISSION: 'Wants permission',
  QUESTION: 'Has a question',
});

/**
 * @typedef {object} Item  One session that needs the person, as the light keeps it.
 * @property {string} id       session id (its page is /app/session/<id>)
 * @property {string} wait     id of the open wait; a new one means a new question
 * @property {string} title
 * @property {string} project
 * @property {string} pc       name of the PC it runs on
 * @property {keyof typeof KIND_LABEL} status
 * @property {number} since    when the wait opened, unix seconds on the site's clock
 */

/**
 * @typedef {'network' | 'timeout' | 'starting' | 'outdated_site' | 'server_error' | 'bad_answer'} Trouble
 */

/**
 * @typedef {object} Counter  The account's change counter, as a queue answer gave it.
 * @property {string} key   for reading its cached copy at /api/v1/mark/<key>
 * @property {number} mark  where it stood at that answer
 */

/** The only shape a counter key has: an id part and 32 hex characters. It goes into a URL path. */
const KEY_SHAPE = /^[A-Za-z0-9_-]{1,200}\.[0-9a-f]{32}$/;
const wholeNumber = (/** @type {unknown} */ v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/**
 * Has anything changed since the last full read? One small request that sends no cookie and that
 * the site answers from its cache, so asking every minute does not keep its database awake (the
 * hosted database sleeps when nothing asks it anything, and is only paid for while awake).
 * Returns the counter, or null when it cannot be read (then the caller reads the queue itself).
 * @param {string} origin
 * @param {string} key
 * @param {typeof fetch} [fetcher]
 * @returns {Promise<number | null>}
 */
export async function readCounter(origin, key, fetcher = fetch) {
  if (!KEY_SHAPE.test(key)) return null;
  try {
    const res = await fetcher(`${origin}/api/v1/mark/${key}`, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    /** @type {any} */
    const body = await res.json();
    return body?.ok === true && wholeNumber(body.mark) ? body.mark : null;
  } catch {
    return null;
  }
}

/**
 * @typedef {{ kind: 'ok', items: Item[], atDesk: number, serverTime: number, counter: Counter | null }
 *   | { kind: 'signed_out' }
 *   | { kind: 'unreachable', reason: Trouble, status?: number }} QueueRead
 */

/**
 * @param {string} origin
 * @param {typeof fetch} [fetcher]
 * @returns {Promise<QueueRead>}
 */
export async function readQueue(origin, fetcher = fetch) {
  /** @type {Response} */
  let res;
  try {
    res = await fetcher(`${origin}/api/v1/me/queue`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      // Never follow a redirect: the light talks to this one site only.
      redirect: 'error',
      headers: { accept: 'application/json', [CLIENT_HEADER]: CLIENT_NAME },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return { kind: 'unreachable', reason: err instanceof Error && err.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
  if (res.status === 401) return { kind: 'signed_out' };
  /** @type {any} */
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (res.status === 409 && body?.errorCode === 'page_out_of_date') return { kind: 'unreachable', reason: 'outdated_site', status: 409 };
  if (res.status === 503) return { kind: 'unreachable', reason: 'starting', status: 503 };
  if (!res.ok) return { kind: 'unreachable', reason: 'server_error', status: res.status };
  const parsed = needsYou(body);
  return parsed ?? { kind: 'unreachable', reason: 'bad_answer', status: res.status };
}

const text = (/** @type {unknown} */ v, /** @type {number} */ max) => (typeof v === 'string' ? v.slice(0, max) : '');
const isRecord = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The sessions in a queue answer that need the person, by the Queue page's own rule: a session
 * whose status is one of the "needs you" ones, with an open wait that a hook is holding
 * (answerable), on a PC that is online and not removed. Waits that can only be answered at the
 * desk are counted separately and never notified. Oldest wait first, like the Queue.
 * Returns null when the answer is not a queue.
 * @param {unknown} body
 * @returns {{ kind: 'ok', items: Item[], atDesk: number, serverTime: number, counter: Counter | null } | null}
 */
export function needsYou(body) {
  if (!isRecord(body)) return null;
  const q = /** @type {Record<string, unknown>} */ (body);
  if (q.ok !== true || typeof q.server_time !== 'number' || !Array.isArray(q.sessions) || !Array.isArray(q.waits) || !Array.isArray(q.pcs)) return null;
  const now = q.server_time;

  /** @type {Map<string, { name: string, online: boolean }>} */
  const pcs = new Map();
  for (const p of q.pcs) {
    if (!isRecord(p) || typeof p.device_id !== 'string') continue;
    const seen = typeof p.last_seen_at === 'number' ? p.last_seen_at : null;
    // The site's own verdict when it sends one ("checking": it was asked to check in a moment ago,
    // and a reply sent meanwhile waits for it); the older rule for a site that does not.
    const reachable = typeof p.reach === 'string' ? p.reach === 'online' || p.reach === 'checking' : seen !== null && now - seen <= PC_QUIET_AFTER_S;
    pcs.set(p.device_id, { name: text(p.name, 80) || 'Unknown PC', online: reachable && p.revoked !== true });
  }

  /** @type {Map<string, { id: string, answerable: boolean, opened: number }>} */
  const waits = new Map();
  for (const w of q.waits) {
    if (!isRecord(w) || typeof w.wait_event_id !== 'string' || typeof w.session_id !== 'string' || typeof w.pc_device_id !== 'string') continue;
    const opened = typeof w.opened_at === 'number' ? w.opened_at : now;
    const key = `${w.pc_device_id}/${w.session_id}`;
    const prev = waits.get(key);
    if (!prev || opened < prev.opened) waits.set(key, { id: w.wait_event_id, answerable: w.answerable === true, opened });
  }

  /** @type {Item[]} */
  const items = [];
  let atDesk = 0;
  for (const s of q.sessions) {
    if (!isRecord(s) || typeof s.session_id !== 'string' || typeof s.pc_device_id !== 'string') continue;
    if (typeof s.status !== 'string' || !NEEDS.has(s.status)) continue;
    const wait = waits.get(`${s.pc_device_id}/${s.session_id}`);
    if (!wait) continue;
    const pc = pcs.get(s.pc_device_id);
    if (!wait.answerable || !pc?.online) {
      atDesk++;
      continue;
    }
    items.push({
      id: s.session_id,
      wait: wait.id,
      title: text(s.title, 200) || 'Untitled session',
      project: text(s.project_slug, 80),
      pc: pc.name,
      status: /** @type {Item['status']} */ (s.status),
      since: wait.opened,
    });
  }
  items.sort((a, b) => a.since - b.since);
  const counter = typeof q.mark_key === 'string' && KEY_SHAPE.test(q.mark_key) && wholeNumber(q.mark) ? { key: q.mark_key, mark: /** @type {number} */ (q.mark) } : null;
  return { kind: 'ok', items, atDesk, serverTime: now, counter };
}

/** Words for each kind of trouble, written for the person. */
export const TROUBLE_TEXT = /** @type {Record<Trouble, string>} */ ({
  network: 'It did not answer. The site may be down, or this computer may be offline.',
  timeout: 'It took too long to answer.',
  starting: 'It is starting up. This usually takes under a minute.',
  outdated_site: 'It needs an update before this light can read it.',
  server_error: 'It answered with an error.',
  bad_answer: 'It answered, but not like a DashLamp site. Check the address in settings.',
});
