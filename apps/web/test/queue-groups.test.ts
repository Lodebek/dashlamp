import { describe, expect, it } from 'vitest';
import type { QueueItem } from '../src/data/types';
import { attentionOf, attentionTotal, groupQueue, labelOf, listOf, markAction, QUEUE_LISTS, summaryText, toneOf, statusLine, unreadSince, whyLine } from '../src/lib/queue-groups';

const NOW = 1_800_000_000;
type Status = QueueItem['session']['status'];

interface Opts {
  wait?: boolean | 'permission';
  answerable?: boolean;
  age?: number;
  adapter?: 'claude-code' | 'browser';
  /** The PC program reports read state. Default true. */
  reports?: boolean;
  finished?: number; // seconds ago
  unread?: boolean;
  failed?: boolean;
  ran?: number;
  ready?: boolean;
}

function item(id: string, status: Status, o: Opts = {}): QueueItem {
  const finishedAt = o.finished === undefined ? null : NOW - o.finished;
  return {
    session: {
      session_id: id,
      adapter: o.adapter ?? 'claude-code',
      project_slug: 'p',
      title: id,
      status,
      updated_at: NOW - (o.age ?? 60),
      reports_unread: o.reports ?? true,
      finished_at: finishedAt,
      unread_since: o.unread ? finishedAt : null,
      failed: o.failed ?? false,
      ran_seconds: o.ran ?? null,
      ready: o.ready ?? false,
    },
    pc_device_id: 'pc',
    wait: o.wait
      ? ({ wait_event_id: 'w-' + id, session_id: id, kind: o.wait === 'permission' ? 'permission' : 'stop', answerable: o.answerable ?? false, opened_at: NOW - (o.age ?? 60) } as QueueItem['wait'])
      : null,
  } as QueueItem;
}
const ids = (xs: QueueItem[]) => xs.map((x) => x.session.session_id);

describe('which list a session is in', () => {
  it('follows the labels in the attention contract', () => {
    expect(listOf(item('a', 'NEEDS_YOU', { wait: true }))).toBe('needs');
    expect(listOf(item('b', 'PERMISSION', { wait: 'permission', answerable: true }))).toBe('needs');
    expect(listOf(item('c', 'QUESTION', { wait: true, answerable: true }))).toBe('needs');
    expect(listOf(item('d', 'IDLE', { finished: 100, unread: true }))).toBe('new');
    expect(listOf(item('d2', 'IDLE', { finished: 100, unread: true, failed: true }))).toBe('failed');
    expect(listOf(item('e', 'IDLE'))).toBe('idle');
    expect(listOf(item('f', 'WORKING'))).toBe('working');
    expect(listOf(item('g', 'UNRESPONSIVE'))).toBe('working');
    expect(listOf(item('h', 'DONE'))).toBe('earlier');
  });

  it('shows the headings in the contract order, with Earlier last', () => {
    expect(QUEUE_LISTS.map((l) => l.title)).toEqual(['Needs you', 'Failed', 'New results', 'Working', 'Idle', 'Earlier']);
    expect(QUEUE_LISTS.map((l) => l.id)).toEqual(['needs', 'failed', 'new', 'working', 'idle', 'earlier']);
  });

  it('a Ready session is in Idle and says Ready; a read finish says Idle', () => {
    const ready = item('r', 'IDLE', { ready: true });
    expect(listOf(ready)).toBe('idle');
    expect(labelOf(ready)).toBe('READY');
    expect(labelOf(item('i', 'IDLE', { finished: 5000 }))).toBe('IDLE');
  });

  it('Needs you is never New or Failed, even with an unread mark set', () => {
    const n = item('n', 'NEEDS_YOU', { wait: true, finished: 100, unread: true });
    expect(listOf(n)).toBe('needs');
    expect(unreadSince(n)).toBeNull();
    expect(listOf(item('p', 'PERMISSION', { wait: 'permission', finished: 100, unread: true, failed: true }))).toBe('needs');
    expect(listOf(item('w', 'WORKING', { finished: 100, unread: true }))).toBe('working');
  });

  it('a failed result that has been read is Idle, and so is a read finish', () => {
    expect(listOf(item('f', 'IDLE', { finished: 100, failed: true }))).toBe('idle');
    expect(listOf(item('g', 'IDLE', { finished: 100 }))).toBe('idle');
  });

  it('an old PC program (cannot report read state): an idle session with an open stop wait is New, else Idle', () => {
    const legacy = item('l', 'IDLE', { reports: false, wait: true, age: 900 });
    expect(listOf(legacy)).toBe('new');
    expect(unreadSince(legacy)).toBe(NOW - 900);
    expect(listOf(item('l2', 'IDLE', { reports: false }))).toBe('idle');
    // Nothing can be marked on those rows.
    expect(markAction(legacy)).toBeNull();
    expect(markAction(item('l3', 'IDLE', { reports: false, finished: 10 }))).toBeNull();
  });

  it('a needs-you session with no open wait is still listed under Needs you (the one that went missing)', () => {
    expect(ids(groupQueue([item('lost', 'NEEDS_YOU')]).needs)).toEqual(['lost']);
  });

  it('an idle session is listed however old it is', () => {
    const g = groupQueue([item('old', 'IDLE', { age: 40 * 3600 }), item('older', 'IDLE', { age: 400 * 3600 })]);
    expect(ids(g.idle)).toEqual(['old', 'older']);
    expect(g.earlier).toHaveLength(0);
  });

  it('only a session that ended is folded under Earlier', () => {
    expect(ids(groupQueue([item('x', 'DONE'), item('y', 'IDLE')]).earlier)).toEqual(['x']);
  });

  it('the longest wait comes first in Needs you, Failed and New; Idle keeps the server order', () => {
    const g = groupQueue([
      item('new', 'NEEDS_YOU', { wait: true, age: 10 }),
      item('old', 'NEEDS_YOU', { wait: true, age: 9000 }),
      item('nowait', 'NEEDS_YOU', { age: 500 }),
      item('f-new', 'IDLE', { finished: 60, unread: true, failed: true }),
      item('f-old', 'IDLE', { finished: 7200, unread: true, failed: true }),
      item('n-new', 'IDLE', { finished: 30, unread: true }),
      item('n-old', 'IDLE', { finished: 3600, unread: true }),
      item('n-mid', 'IDLE', { finished: 900, unread: true }),
    ]);
    expect(ids(g.needs)).toEqual(['old', 'nowait', 'new']);
    expect(ids(g.failed)).toEqual(['f-old', 'f-new']);
    expect(ids(g.new)).toEqual(['n-old', 'n-mid', 'n-new']);
    expect(ids(groupQueue([item('1', 'IDLE'), item('2', 'IDLE', { age: 5 })]).idle)).toEqual(['1', '2']);
  });

  it('nothing falls into no list, whatever the status', () => {
    const all: Status[] = ['WORKING', 'NEEDS_YOU', 'PERMISSION', 'QUESTION', 'IDLE', 'DONE', 'UNRESPONSIVE'];
    const items = all.flatMap((s) => [item(s + '1', s), item(s + '2', s, { wait: true, finished: 5, unread: true })]);
    const g = groupQueue(items);
    expect(Object.values(g).reduce((n, xs) => n + xs.length, 0)).toBe(items.length);
    expect(groupQueue([item('odd', 'SOMETHING_NEW' as Status)]).idle).toHaveLength(1);
  });

  it('the 15-session mix from the real PC: mostly old idle, a few lit, every one listed', () => {
    const items: QueueItem[] = [
      ...[1, 2, 3, 4].map((n) => item('done' + n, 'DONE', { age: n * 7200 })),
      item('hooked-needs', 'NEEDS_YOU'),
      ...[1, 2, 3, 4].map((n) => item('idle-cc' + n, 'IDLE', { age: n * 20000, finished: n * 20000 })),
      item('idle-ready', 'IDLE', { ready: true }),
      ...[1, 2].map((n) => item('idle-chat' + n, 'IDLE', { adapter: 'browser', age: n * 30000 })),
      item('seen-new', 'IDLE', { finished: 7200, unread: true, ran: 2520 }),
      item('seen-working', 'WORKING'),
      item('seen-failed', 'IDLE', { finished: 3600, unread: true, failed: true }),
    ];
    expect(items).toHaveLength(15);
    const g = groupQueue(items);
    expect(ids(g.needs)).toEqual(['hooked-needs']);
    expect(ids(g.failed)).toEqual(['seen-failed']);
    expect(ids(g.new)).toEqual(['seen-new']);
    expect(ids(g.working)).toEqual(['seen-working']);
    expect(g.idle).toHaveLength(7);
    expect(ids(g.earlier).sort()).toEqual(['done1', 'done2', 'done3', 'done4']);
    expect(Object.values(g).reduce((n, xs) => n + xs.length, 0)).toBe(15);
    expect(attentionOf(g)).toEqual({ needs: 1, failed: 1, fresh: 1 });
    expect(attentionTotal(attentionOf(g))).toBe(3);
  });
});

describe('the summary line', () => {
  it('names each non-zero count in order, and says so when nothing needs you', () => {
    expect(summaryText({ needs: 1, failed: 0, fresh: 3 })).toBe('1 needs you · 3 new');
    expect(summaryText({ needs: 1, failed: 1, fresh: 3 })).toBe('1 needs you · 1 failed · 3 new');
    expect(summaryText({ needs: 0, failed: 2, fresh: 0 })).toBe('2 failed');
    expect(summaryText({ needs: 0, failed: 0, fresh: 4 })).toBe('4 new');
    expect(summaryText({ needs: 0, failed: 0, fresh: 0 })).toBe('Nothing needs you');
  });
});

describe('what a row says about itself', () => {
  it('labels and colours each list; colour is never alone', () => {
    expect(labelOf(item('a', 'NEEDS_YOU'))).toBe('NEEDS YOU');
    expect(labelOf(item('b', 'IDLE', { finished: 5, unread: true, failed: true }))).toBe('FAILED');
    expect(labelOf(item('c', 'IDLE', { finished: 5, unread: true }))).toBe('NEW');
    expect(labelOf(item('d', 'WORKING'))).toBe('WORKING');
    expect(toneOf('needs')).toBe('amber');
    expect(toneOf('failed')).toBe('red');
    expect(toneOf('new')).toBe('blue');
    expect(toneOf('working')).toBe('green');
    expect(toneOf('idle')).toBe('neutral');
  });

  it('lit rows say why and since when; ran time only from a minute up', () => {
    expect(whyLine(item('a', 'NEEDS_YOU', { wait: true, age: 300 }), NOW)).toBe('Asked 5 min ago');
    expect(whyLine(item('b', 'IDLE', { finished: 3600, unread: true, failed: true }), NOW)).toBe('Failed 1 h ago');
    expect(whyLine(item('c', 'IDLE', { finished: 7200, unread: true }), NOW)).toBe('Finished 2 h ago');
    expect(whyLine(item('d', 'IDLE', { finished: 7200, unread: true, ran: 2520 }), NOW)).toBe('Finished 2 h ago · ran 42 min');
    expect(whyLine(item('e', 'IDLE', { finished: 7200, unread: true, ran: 59 }), NOW)).toBe('Finished 2 h ago');
    expect(whyLine(item('f', 'IDLE'), NOW)).toBeNull();
    expect(whyLine(item('g', 'WORKING'), NOW)).toBeNull();
  });

  it('statusLine uses one set of words on the Queue and the session page', () => {
    expect(statusLine(item('a', 'NEEDS_YOU', { wait: true, age: 360 }), NOW)).toBe('Asked 6 min ago');
    expect(statusLine(item('b', 'IDLE', { finished: 3600, unread: true, failed: true }), NOW)).toBe('Failed 1 h ago');
    expect(statusLine(item('c', 'IDLE', { finished: 10800, unread: true, ran: 2700 }), NOW)).toBe('Finished 3 h ago · ran 45 min');
    expect(statusLine(item('d', 'WORKING'), NOW)).toBe('Running');
    expect(statusLine(item('e', 'IDLE', { finished: 7200 }), NOW)).toBe('Finished 2 h ago');
    expect(statusLine(item('f', 'IDLE'), NOW)).toBe('Idle');
    expect(statusLine(item('g', 'DONE'), NOW)).toBe('Session ended');
  });

  it('Mark read / unread only where it can apply: never Needs you or Working', () => {
    expect(markAction(item('a', 'IDLE', { finished: 5, unread: true }))).toBe('read');
    expect(markAction(item('b', 'IDLE', { finished: 5 }))).toBe('unread');
    expect(markAction(item('c', 'IDLE', { ready: true }))).toBeNull(); // never finished
    expect(markAction(item('d', 'NEEDS_YOU', { wait: true, finished: 5, unread: true }))).toBeNull();
    expect(markAction(item('e', 'WORKING', { finished: 5, unread: true }))).toBeNull();
    expect(markAction(item('f', 'DONE', { finished: 5 }))).toBeNull();
  });
});
