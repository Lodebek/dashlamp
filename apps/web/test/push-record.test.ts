/** The on-device notification record as the page reads it, and the tidying done when the app opens. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueView } from '../src/data/types';
import { addPushRecord, describePushRecord, onPushRecord, readPushRecord, RECORD_DB, RECORD_KEEP, RECORD_STORE, tidyNotifications, type PushRecordEntry } from '../src/lib/push-record';
import { fakeIndexedDB } from './fake-indexeddb';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ASKED = 1_800_000_000_000;

let db: ReturnType<typeof fakeIndexedDB>;
let shown: Array<{ tag: string; data?: { at?: number }; timestamp?: number; closed: boolean }>;
let visibility: string;

beforeEach(() => {
  db = fakeIndexedDB();
  shown = [];
  visibility = 'visible';
  vi.stubGlobal('indexedDB', db);
  vi.stubGlobal('document', {
    get visibilityState() {
      return visibility;
    },
  });
  vi.stubGlobal('navigator', {
    serviceWorker: { ready: Promise.resolve({ getNotifications: async () => shown.map((n) => ({ ...n, close: () => (n.closed = true) })) }) },
  });
});
afterEach(() => void vi.unstubAllGlobals());

const note = (tag: string, at: number = ASKED - 1000) => ({ tag, data: { at }, closed: false });
const item = (n: number, status: string, extra: Record<string, unknown> = {}) => ({
  session: { session_id: id(n), status, reports_unread: true, unread_since: null, failed: false, ...extra },
  pc_device_id: 'pc',
  wait: null,
});
const queue = (items: unknown[], extra: Partial<QueueView> = {}) => ({ backend: 'ok', requested_ms: ASKED, items, ...extra }) as unknown as QueueView;
const open = () => shown.filter((n) => !n.closed).map((n) => n.tag);

describe('tidying notifications when the app is opened', () => {
  it('closes those of sessions no longer in Needs you, Failed or New, and records how many', async () => {
    shown = [1, 2, 3, 4, 5, 6].map((n) => note(`session-${id(n)}`));
    shown.push(note(''));
    const list = queue([
      item(1, 'QUESTION'),
      item(2, 'IDLE', { unread_since: 5, failed: true }),
      item(3, 'IDLE', { unread_since: 5 }),
      item(4, 'WORKING'),
      item(5, 'IDLE'),
      // 6 is no longer listed at all
    ]);
    let told = 0;
    const off = onPushRecord(() => told++);
    expect(await tidyNotifications(list)).toBe(3);
    off();
    expect(open()).toEqual([`session-${id(1)}`, `session-${id(2)}`, `session-${id(3)}`, '']);
    expect(await readPushRecord()).toEqual([{ at: expect.any(Number), type: 'tidy', shown: false, closed: 3 }]);
    expect(told).toBe(1);
  });

  it('records nothing when there is nothing to close', async () => {
    shown = [note(`session-${id(1)}`)];
    expect(await tidyNotifications(queue([item(1, 'PERMISSION')]))).toBe(0);
    expect(await readPushRecord()).toEqual([]);
  });

  it('leaves a notification shown after the list was asked for, or of unknown age', async () => {
    shown = [note(`session-${id(1)}`, ASKED + 1), { tag: `session-${id(2)}`, closed: false }];
    expect(await tidyNotifications(queue([]))).toBe(0);
    expect(open()).toHaveLength(2);
    // One from an older worker has only the browser's timestamp.
    shown = [{ tag: `session-${id(3)}`, timestamp: ASKED - 1, closed: false }];
    expect(await tidyNotifications(queue([]))).toBe(1);
  });

  it('closes nothing on a waking or unstamped list, or while the page is hidden', async () => {
    shown = [note(`session-${id(1)}`)];
    expect(await tidyNotifications(queue([], { backend: 'waking' }))).toBe(0);
    expect(await tidyNotifications(queue([], { requested_ms: undefined }))).toBe(0);
    visibility = 'hidden';
    expect(await tidyNotifications(queue([]))).toBe(0);
    expect(open()).toHaveLength(1);
  });
});

describe('the record', () => {
  it('keeps the newest thirty, newest first', async () => {
    for (let i = 1; i <= RECORD_KEEP + 4; i++) await addPushRecord({ at: i, type: 'needs', shown: true });
    const all = await readPushRecord();
    expect(all).toHaveLength(RECORD_KEEP);
    expect([all[0]!.at, all.at(-1)!.at]).toEqual([34, 5]);
  });

  it('is empty, without failing, where there is no storage', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await addPushRecord({ at: 1, type: 'needs', shown: true });
    expect(await readPushRecord()).toEqual([]);
  });

  it('reads as one plain line each', () => {
    const at = new Date(2026, 11, 24, 18, 25).getTime();
    const line = (e: Omit<PushRecordEntry, 'at'>) => describePushRecord({ at, ...e }).replace(/\s/g, ' ');
    expect(line({ type: 'needs', level: 1, shown: true })).toBe('6:25 PM · Needs you · shown');
    expect(line({ type: 'result', level: 2, shown: true })).toBe('6:25 PM · Result · shown');
    expect(line({ type: 'clear', shown: false, closed: 1 })).toBe('6:25 PM · Take-down · closed 1');
    expect(line({ type: 'clear', shown: false, closed: 0 })).toBe('6:25 PM · Take-down · nothing to close');
    expect(line({ type: 'tidy', shown: false, closed: 2 })).toBe('6:25 PM · Tidied on open · closed 2');
    expect(line({ type: 'test', shown: true })).toBe('6:25 PM · Test · shown');
    expect(line({ type: 'other', shown: true })).toBe('6:25 PM · Other · shown');
  });

  it('is the same store the worker writes', () => {
    const sw = readFileSync(fileURLToPath(new URL('../public/sw.js', import.meta.url)), 'utf8');
    expect(sw).toContain(`const RECORD_DB = '${RECORD_DB}';`);
    expect(sw).toContain(`const RECORD_STORE = '${RECORD_STORE}';`);
    expect(sw).toContain(`const RECORD_KEEP = ${RECORD_KEEP};`);
  });
});
