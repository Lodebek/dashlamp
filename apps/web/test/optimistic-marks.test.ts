import { describe, expect, it } from 'vitest';
import type { QueueItem } from '../src/data/types';
import { applyMarks, applyMarkToSession, MARK_TTL_MS, pruneMarks, readAllMarks, type PendingMarks } from '../src/lib/optimistic-marks';

const T0 = 1_000_000;

function row(id: string, o: { status?: string; finished?: number | null; unread?: boolean; reports?: boolean } = {}): QueueItem {
  const finished = o.finished === undefined ? 5000 : o.finished;
  return {
    session: {
      session_id: id, adapter: 'claude-code', project_slug: 'p', title: id, status: o.status ?? 'IDLE', updated_at: 1,
      reports_unread: o.reports ?? true, finished_at: finished, unread_since: o.unread === false ? null : finished, failed: false, ran_seconds: null, ready: false,
    },
    pc_device_id: 'pc',
    wait: null,
  } as QueueItem;
}

describe('optimistic marks', () => {
  it('lays a read mark over an unread session at once, and an unread mark over a read one', () => {
    const marks: PendingMarks = { a: { finishedAt: 5000, read: true, at: T0 }, b: { finishedAt: 5000, read: false, at: T0 } };
    const out = applyMarks([row('a'), row('b', { unread: false }), row('c')], marks, T0 + 100);
    expect(out.map((i) => i.session.unread_since)).toEqual([null, 5000, 5000]);
  });

  it('ignores a mark for an earlier finish, an expired one, and a PC that cannot report read state', () => {
    const stale: PendingMarks = { a: { finishedAt: 4000, read: true, at: T0 } };
    expect(applyMarkToSession(row('a').session, stale, T0).unread_since).toBe(5000);
    const old: PendingMarks = { a: { finishedAt: 5000, read: true, at: T0 } };
    expect(applyMarkToSession(row('a').session, old, T0 + MARK_TTL_MS).unread_since).toBe(5000);
    expect(applyMarkToSession(row('a', { reports: false }).session, old, T0).unread_since).toBe(5000);
  });

  it('leaves untouched items as the same objects', () => {
    const items = [row('a'), row('b')];
    const out = applyMarks(items, { a: { finishedAt: 5000, read: true, at: T0 } }, T0);
    expect(out[1]).toBe(items[1]);
    expect(out[0]).not.toBe(items[0]);
  });

  it('drops a mark once the data catches up, the finish moves on, the session is gone, or it is too old', () => {
    const marks: PendingMarks = {
      caught: { finishedAt: 5000, read: true, at: T0 },
      waiting: { finishedAt: 5000, read: true, at: T0 },
      moved: { finishedAt: 4000, read: true, at: T0 },
      gone: { finishedAt: 5000, read: true, at: T0 },
    };
    const items = [row('caught', { unread: false }), row('waiting'), row('moved')];
    expect(Object.keys(pruneMarks(items, marks, T0 + 1000))).toEqual(['waiting']);
    expect(Object.keys(pruneMarks([row('waiting')], { waiting: marks.waiting! }, T0 + MARK_TTL_MS + 1))).toEqual([]);
  });

  it('returns the same object when nothing was dropped', () => {
    const marks: PendingMarks = { a: { finishedAt: 5000, read: true, at: T0 } };
    expect(pruneMarks([row('a')], marks, T0 + 1)).toBe(marks);
  });

  it('Mark all read covers every unread markable session, and nothing else', () => {
    const out = readAllMarks(
      [row('new'), row('read', { unread: false }), row('working', { status: 'WORKING' }), row('needs', { status: 'NEEDS_YOU' }), row('legacy', { reports: false }), row('never', { finished: null, unread: false })],
      T0,
    );
    expect(Object.keys(out)).toEqual(['new']);
    expect(out.new).toEqual({ finishedAt: 5000, read: true, at: T0 });
  });
});
