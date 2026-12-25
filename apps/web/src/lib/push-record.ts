/**
 * The on-device record of what became of notifications here, and the tidying done when the app is
 * opened. The worker (public/sw.js) writes a line for each push it receives; the page adds one when
 * it closes notifications itself. Kinds and counts only: no titles, words, ids or tags. Nothing is
 * sent anywhere. Shown under Settings, "Notifications this device received".
 */
import type { QueueView } from '@/data/types';
import { listOf } from './queue-groups';

// The same as in public/sw.js (a test keeps them equal).
export const RECORD_DB = 'dashlamp-notification-record';
export const RECORD_STORE = 'entries';
export const RECORD_KEEP = 30;

export interface PushRecordEntry {
  /** When, in milliseconds since 1970. */
  at: number;
  type: 'needs' | 'result' | 'clear' | 'test' | 'other' | 'tidy';
  level?: 1 | 2;
  shown: boolean;
  /** For a take-down or a tidying: how many notifications were closed. */
  closed?: number;
}

const LABEL: Record<PushRecordEntry['type'], string> = {
  needs: 'Needs you',
  result: 'Result',
  clear: 'Take-down',
  test: 'Test',
  other: 'Other',
  tidy: 'Tidied on open',
};

/** One entry as a line a person can read. */
export function describePushRecord(e: PushRecordEntry): string {
  const time = new Date(e.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  let done = e.shown ? 'shown' : 'not shown';
  if (!e.shown && (e.type === 'clear' || e.type === 'tidy')) done = e.closed ? `closed ${e.closed}` : 'nothing to close';
  return `${time} · ${LABEL[e.type] ?? LABEL.other} · ${done}`;
}

/** Runs `work` in one transaction on the record. Rejects where there is no storage. */
function withStore(mode: IDBTransactionMode, work: (store: IDBObjectStore) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(RECORD_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(RECORD_STORE, { autoIncrement: true });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction(RECORD_STORE, mode);
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
        work(tx.objectStore(RECORD_STORE));
      } catch (e) {
        db.close();
        reject(e);
      }
    };
  });
}

/** Newest first. Anything unreadable counts as nothing kept. */
export async function readPushRecord(): Promise<PushRecordEntry[]> {
  try {
    let all: PushRecordEntry[] = [];
    await withStore('readonly', (store) => {
      const req = store.getAll();
      req.onsuccess = () => {
        all = req.result as PushRecordEntry[];
      };
    });
    return all.filter((e) => e && typeof e.at === 'number' && typeof e.type === 'string').reverse();
  } catch {
    return [];
  }
}

const listeners = new Set<() => void>();

/** Called after this page adds to the record. Returns how to stop. */
export function onPushRecord(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Appends one entry and keeps the newest ones. Never throws. */
export async function addPushRecord(entry: PushRecordEntry): Promise<void> {
  try {
    await withStore('readwrite', (store) => {
      store.add(entry);
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const key of keys.result.slice(0, -RECORD_KEEP)) store.delete(key);
      };
    });
    for (const l of listeners) l();
  } catch {
    // No storage: nothing is kept.
  }
}

const SESSION_TAG = /^session-([0-9a-fA-F-]{36})$/;

/**
 * Closes the notifications of sessions that are no longer in Needs you, Failed or New results.
 * `queue` must be an answer just read from the server. A notification shown after that answer was
 * asked for is left alone (the answer may be older than what it says), and so is one with no
 * session tag (the test notification). Returns how many were closed. Never throws.
 */
export async function tidyNotifications(queue: QueueView): Promise<number> {
  try {
    const asked = queue.requested_ms;
    if (queue.backend !== 'ok' || asked === undefined) return 0;
    if (document.visibilityState !== 'visible' || !('serviceWorker' in navigator)) return 0;
    const wanted = new Set(queue.items.filter((i) => ['needs', 'failed', 'new'].includes(listOf(i))).map((i) => i.session.session_id));
    const reg = await navigator.serviceWorker.ready;
    let closed = 0;
    for (const n of await reg.getNotifications()) {
      const id = SESSION_TAG.exec(n.tag)?.[1];
      if (!id || wanted.has(id)) continue;
      const shownAt: unknown = (n.data as { at?: unknown } | null)?.at ?? (n as Notification & { timestamp?: number }).timestamp;
      if (typeof shownAt !== 'number' || shownAt >= asked) continue;
      n.close();
      closed++;
    }
    if (closed > 0) await addPushRecord({ at: Date.now(), type: 'tidy', shown: false, closed });
    return closed;
  } catch {
    return 0;
  }
}
