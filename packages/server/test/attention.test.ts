/**
 * The attention model on the server (attention contract, December 21, 2026): unread finishes,
 * failures, the phone's read and unread marks and how they reach a PC, per-phone preferences, and
 * the decision table for which events become a push.
 */
import { describe, expect, it } from 'vitest';
import { decide, type DecideInput } from '../src/push/decide.js';
import { DEFAULT_PREFS, checkPrefs, inQuietHours, readPrefs } from '../src/push/prefs.js';
import { harness, session, wait, type Harness, type Pc } from './helpers.js';

async function person(h: Harness, name: string) {
  const user = await h.user(name);
  const pc = await h.pairPc(user);
  const phone = await h.pairPhone(user);
  return { user, pc, phone };
}

const finished = (h: Harness, over: Record<string, unknown> = {}) => {
  const at = h.now() - 100;
  return session({ status: 'IDLE', title: 'Made-up finished work', finished_at: at, unread_since: at, ran_seconds: 42, ...over } as never);
};

const queue = async (h: Harness, user: string) => (await h.call('GET', '/api/v1/me/queue', { as: { user } })).body;
const mark = (h: Harness, user: string, id: string, action: 'read' | 'unread', finished_at: number) =>
  h.call('POST', `/api/v1/me/sessions/${id}/mark`, { as: { user }, body: { action, finished_at } });

describe('the attention fields', () => {
  it('are stored and read back; a PC program from before them is "does not report"', async () => {
    const h = await harness();
    const { user, pc } = await person(h, 'fields');
    const failed = finished(h, { failed: true });
    const ready = session({ status: 'IDLE', ready: true, unread_since: null } as never);
    const old = session({ status: 'IDLE' });
    expect((await h.sync(pc, { sessions: [failed, ready, old] })).status).toBe(200);
    const q = (await queue(h, user)).sessions as Array<Record<string, unknown>>;
    const by = (id: string) => q.find((s) => s.session_id === id)!;
    expect(by(failed.session_id)).toMatchObject({ reports_unread: true, failed: true, unread_since: failed.unread_since, finished_at: failed.finished_at, ran_seconds: 42, ready: false });
    expect(by(ready.session_id)).toMatchObject({ reports_unread: true, ready: true, unread_since: null, finished_at: null });
    expect(by(old.session_id)).toMatchObject({ reports_unread: false, unread_since: null, failed: false });
  });

  it('a bad field is refused like any other bad snapshot', async () => {
    const h = await harness();
    const { pc } = await person(h, 'bad');
    const r = await h.sync(pc, { sessions: [{ ...finished(h), unread_since: 'yesterday' } as never] });
    expect(r.status).toBe(400);
  });
});

describe('marking read and unread from a phone', () => {
  it('reads at once for every page, is handed to the PC as plain data, and stays for ten minutes at most', async () => {
    const h = await harness();
    const { user, pc } = await person(h, 'mark');
    const s = finished(h);
    await h.sync(pc, { sessions: [s] });
    const r = await mark(h, user, s.session_id, 'read', s.finished_at!);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, session_id: s.session_id, unread_since: null });
    expect(((await queue(h, user)).sessions[0] as { unread_since: unknown }).unread_since).toBeNull();

    // The PC hears of it, in exactly the contract's shape.
    const got = await h.sync(pc, { sessions: [s] });
    expect(got.body.read_marks).toHaveLength(1);
    expect(Object.keys(got.body.read_marks[0]).sort()).toEqual(['action', 'finished_at', 'mark_id', 'session_id']);
    expect(got.body.read_marks[0]).toMatchObject({ session_id: s.session_id, action: 'read', finished_at: s.finished_at });
    // The PC has not caught up (it still says unread): for a minute the phone's word stands.
    expect(((await queue(h, user)).sessions[0] as { unread_since: unknown }).unread_since).toBeNull();
    // A minute after the PC was told, its own picture wins again.
    h.advance(61);
    await h.sync(pc, { sessions: [s] });
    expect(((await queue(h, user)).sessions[0] as { unread_since: unknown }).unread_since).toBe(s.finished_at);
    // Ten minutes after it was asked for, it is no longer offered.
    h.advance(600);
    expect((await h.sync(pc, { sessions: [s] })).body.read_marks).toEqual([]);

    // Mark unread brings it back.
    const u = await mark(h, user, s.session_id, 'unread', s.finished_at!);
    expect(u.body.unread_since).toBe(s.finished_at);
    expect((await h.sync(pc, { sessions: [s] })).body.read_marks[0]).toMatchObject({ action: 'unread' });
  });

  it('is refused for a finish that has moved on, for Needs you, for Working, and for a PC that does not report', async () => {
    const h = await harness();
    const { user, pc } = await person(h, 'limits');
    const idle = finished(h);
    const needs = session({ status: 'NEEDS_YOU', unread_since: h.now() - 50, finished_at: h.now() - 50 } as never);
    const working = session({ status: 'WORKING', unread_since: null } as never);
    const old = session({ status: 'IDLE' });
    await h.sync(pc, { sessions: [idle, needs, working, old], waits: [wait(needs.session_id)] });
    const code = async (id: string, at: number) => (await mark(h, user, id, 'read', at)).body.errorCode;
    expect(await code(idle.session_id, idle.finished_at! - 1)).toBe('finish_moved_on');
    expect(await code(needs.session_id, needs.finished_at!)).toBe('not_markable');
    expect(await code(working.session_id, 5)).toBe('not_markable');
    expect(await code(old.session_id, 5)).toBe('not_markable');
    expect((await mark(h, user, '00000000-0000-4000-8000-000000000000', 'read', 5)).status).toBe(404);
    expect((await mark(h, user, idle.session_id, 'sideways' as never, 5)).status).toBe(400);
    // Nothing above changed anything.
    expect((await h.sync(pc, { sessions: [idle, needs, working, old], waits: [wait(needs.session_id)] })).body.read_marks).toEqual([]);
  });

  it('one account cannot mark another account\'s session', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    const b = await person(h, 'bob');
    const s = finished(h);
    await h.sync(a.pc, { sessions: [s] });
    expect((await mark(h, b.user, s.session_id, 'read', s.finished_at!)).status).toBe(404);
    expect(((await queue(h, a.user)).sessions[0] as { unread_since: unknown }).unread_since).toBe(s.finished_at);
  });

  it('a mark is for the PC that owns the session only', async () => {
    const h = await harness();
    const { user, pc } = await person(h, 'two-pcs');
    const other = await h.pairPc(user, 'Laptop');
    const s = finished(h);
    await h.sync(pc, { sessions: [s] });
    await mark(h, user, s.session_id, 'read', s.finished_at!);
    expect((await h.sync(other, { sessions: [] })).body.read_marks).toEqual([]);
    expect((await h.sync(pc, { sessions: [s] })).body.read_marks).toHaveLength(1);
  });

  it('Mark all read clears every unread result and failure and never a Needs you', async () => {
    const h = await harness();
    const { user, pc } = await person(h, 'all');
    const a = finished(h);
    const b = finished(h, { failed: true });
    const read = finished(h, { unread_since: null });
    const needs = session({ status: 'NEEDS_YOU', unread_since: null } as never);
    const w = wait(needs.session_id);
    await h.sync(pc, { sessions: [a, b, read, needs], waits: [w] });
    const r = await h.call('POST', '/api/v1/me/marks/read-all', { as: { user }, body: {} });
    expect(r.body).toEqual({ ok: true, marked: 2 });
    const q = (await queue(h, user)).sessions as Array<{ session_id: string; status: string; unread_since: number | null }>;
    expect(q.filter((s) => s.unread_since !== null)).toEqual([]);
    expect(q.find((s) => s.session_id === needs.session_id)!.status).toBe('NEEDS_YOU');
    expect((await h.sync(pc, { sessions: [a, b, read, needs], waits: [w] })).body.read_marks.map((m: { session_id: string }) => m.session_id).sort()).toEqual([a.session_id, b.session_id].sort());
    expect((await h.call('POST', '/api/v1/me/marks/read-all', { as: { user }, body: { x: 1 } })).status).toBe(400);
    expect((await h.call('POST', '/api/v1/me/marks/read-all', { body: {} })).status).toBe(401);
  });

  it('a new finish after a read is unread again: the PC\'s word on a different finish is never held back', async () => {
    const h = await harness();
    const { user, pc } = await person(h, 'again');
    const s = finished(h);
    await h.sync(pc, { sessions: [s] });
    await mark(h, user, s.session_id, 'read', s.finished_at!);
    h.advance(30);
    const next = { ...s, finished_at: h.now(), unread_since: h.now() };
    await h.sync(pc, { sessions: [next] });
    expect(((await queue(h, user)).sessions[0] as { unread_since: unknown }).unread_since).toBe(next.unread_since);
  });
});

describe('notification preferences', () => {
  it('default, save, read back, and refuse nonsense; work without push keys', async () => {
    const h = await harness();
    const { user, phone } = await person(h, 'prefs');
    const path = `/api/v1/me/notify-prefs/${phone.deviceId}`;
    expect((await h.call('GET', path, { as: { user } })).body).toEqual({ ok: true, device_id: phone.deviceId, prefs: DEFAULT_PREFS });
    const sid = '11111111-1111-4111-8111-111111111111';
    const want = { level1: true, level2: false, atDesk: true, showQuestion: false, quiet: { start: '22:00', end: '07:00', tz: 'America/New_York' }, muted: [sid], watch: [] };
    expect((await h.call('PUT', path, { as: { user }, body: want })).status).toBe(200);
    expect((await h.call('GET', path, { as: { user } })).body.prefs).toEqual(want);
    for (const bad of [{ ...want, level1: 'yes' }, { ...want, quiet: { start: '25:00', end: '07:00', tz: 'UTC' } }, { ...want, quiet: { start: '22:00', end: '07:00', tz: 'Mars/Base' } }, { ...want, muted: ['x'] }, { ...want, extra: 1 }, { ...want, atDesk: 'yes' }, { ...want, showQuestion: 1 }, { ...want, watch: Array(51).fill(sid) }]) {
      expect((await h.call('PUT', path, { as: { user }, body: bad })).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
    // Not another account's phone, not a PC, not a made-up id.
    const other = await person(h, 'other');
    expect((await h.call('GET', path, { as: { user: other.user } })).status).toBe(404);
    expect((await h.call('GET', `/api/v1/me/notify-prefs/${other.pc.pcId}`, { as: { user: other.user } })).status).toBe(404);
    expect((await h.call('GET', path)).status).toBe(401);
  });

  it('quiet hours follow the time zone, overnight included', () => {
    const q = { start: '22:00', end: '07:00', tz: 'America/New_York' };
    const at = (iso: string) => Date.parse(iso) / 1000;
    expect(inQuietHours(q, at('2026-12-21T03:30:00Z'))).toBe(true); // 22:30 in New York
    expect(inQuietHours(q, at('2026-12-21T15:00:00Z'))).toBe(false); // 10:00
    expect(inQuietHours(q, at('2026-12-21T12:00:00Z'))).toBe(false); // 07:00 exactly: ended
    expect(inQuietHours({ start: '09:00', end: '17:00', tz: 'Asia/Tokyo' }, at('2026-12-21T01:00:00Z'))).toBe(true); // 10:00 in Tokyo
    expect(inQuietHours({ start: '09:00', end: '09:00', tz: 'UTC' }, at('2026-12-21T09:00:00Z'))).toBe(false);
    expect(inQuietHours(null, 0)).toBe(false);
  });

  it('what is stored is read leniently', () => {
    expect(readPrefs({})).toEqual(DEFAULT_PREFS);
    expect(readPrefs(null)).toEqual(DEFAULT_PREFS);
    expect(readPrefs({ level1: false, muted: ['junk', '11111111-1111-4111-8111-111111111111'] })).toMatchObject({ level1: false, level2: true, muted: ['11111111-1111-4111-8111-111111111111'] });
    expect(checkPrefs({ ...DEFAULT_PREFS }).ok).toBe(true);
    // A page from before the setting existed can still save; it reads as off. Only true turns it on.
    const { atDesk: _omitted, ...older } = DEFAULT_PREFS;
    expect(checkPrefs(older)).toMatchObject({ ok: true, prefs: { atDesk: false } });
    expect(checkPrefs({ ...DEFAULT_PREFS, atDesk: true })).toMatchObject({ ok: true, prefs: { atDesk: true } });
    expect(readPrefs({ atDesk: 'yes' }).atDesk).toBe(false);
    expect(readPrefs({ atDesk: true }).atDesk).toBe(true);
    expect(DEFAULT_PREFS.atDesk).toBe(false);
  });
});

describe('the push decision table (contract section 6)', () => {
  const base: DecideInput = { kind: 'needs', away: false, waitedSeconds: 0, ranSeconds: null, watched: false, muted: false, prefs: { ...DEFAULT_PREFS }, nowSec: Date.parse('2026-12-21T15:00:00Z') / 1000, alreadyPushed: false };
  const d = (o: Partial<DecideInput>) => decide({ ...base, ...o });
  const q = { start: '09:00', end: '17:00', tz: 'UTC' };

  it.each<[string, Partial<DecideInput>, string, string, 1 | 2]>([
    ['Needs you, away', { kind: 'needs', away: true }, 'send', 'send_away', 1],
    ['Failed, away', { kind: 'failed', away: true }, 'send', 'send_away', 1],
    ['Needs you, at the desk, phone asked to be told anyway', { kind: 'needs', prefs: { ...DEFAULT_PREFS, atDesk: true } }, 'send', 'send_at_desk', 1],
    ['Failed, at the desk, phone asked to be told anyway', { kind: 'failed', prefs: { ...DEFAULT_PREFS, atDesk: true } }, 'send', 'send_at_desk', 1],
    ['watched New, at the desk, phone asked to be told anyway', { kind: 'new', watched: true, prefs: { ...DEFAULT_PREFS, atDesk: true } }, 'send', 'send_at_desk', 1],
    ['New, at the desk, phone asked to be told anyway: level 2 keeps its rule', { kind: 'new', ranSeconds: 3600, prefs: { ...DEFAULT_PREFS, atDesk: true } }, 'skip', 'at_desk', 2],
    ['told anyway does not beat level 1 off', { kind: 'needs', prefs: { ...DEFAULT_PREFS, atDesk: true, level1: false } }, 'skip', 'level_off', 1],
    ['told anyway does not beat a mute', { kind: 'needs', muted: true, prefs: { ...DEFAULT_PREFS, atDesk: true } }, 'skip', 'muted', 1],
    ['told anyway still waits for quiet hours to end', { kind: 'needs', prefs: { ...DEFAULT_PREFS, atDesk: true, quiet: q } }, 'defer', 'quiet_hours', 1],
    ['Needs you, at the desk, 9 minutes', { kind: 'needs', waitedSeconds: 599 }, 'defer', 'waiting', 1],
    ['Needs you, at the desk, 10 minutes', { kind: 'needs', waitedSeconds: 600 }, 'send', 'send_waited', 1],
    ['Failed, at the desk, 10 minutes', { kind: 'failed', waitedSeconds: 600 }, 'send', 'send_waited', 1],
    ['New, away, ran 11 minutes', { kind: 'new', away: true, ranSeconds: 660 }, 'send', 'send_long_turn', 2],
    ['New, away, ran exactly 10 minutes', { kind: 'new', away: true, ranSeconds: 600 }, 'skip', 'short_turn', 2],
    ['New, away, ran 20 seconds', { kind: 'new', away: true, ranSeconds: 20 }, 'skip', 'short_turn', 2],
    ['New, away, run time unknown', { kind: 'new', away: true, ranSeconds: null }, 'skip', 'short_turn', 2],
    ['New, at the desk, ran an hour', { kind: 'new', away: false, ranSeconds: 3600 }, 'skip', 'at_desk', 2],
    ['New, unread for hours, at the desk: never escalated', { kind: 'new', away: false, ranSeconds: 3600, waitedSeconds: 9999 }, 'skip', 'at_desk', 2],
    ['New on a watched session, short turn, away', { kind: 'new', away: true, ranSeconds: 5, watched: true }, 'send', 'send_away', 1],
    ['New on a watched session, at the desk, just finished', { kind: 'new', watched: true }, 'defer', 'waiting', 1],
    ['New on a watched session, at the desk, 10 minutes', { kind: 'new', watched: true, waitedSeconds: 600 }, 'send', 'send_waited', 1],
    ['level 1 off', { kind: 'needs', away: true, prefs: { ...DEFAULT_PREFS, level1: false } }, 'skip', 'level_off', 1],
    ['level 2 off', { kind: 'new', away: true, ranSeconds: 900, prefs: { ...DEFAULT_PREFS, level2: false } }, 'skip', 'level_off', 2],
    ['level 1 off does not stop a level 2', { kind: 'new', away: true, ranSeconds: 900, prefs: { ...DEFAULT_PREFS, level1: false } }, 'send', 'send_long_turn', 2],
    ['muted session', { kind: 'needs', away: true, muted: true }, 'skip', 'muted', 1],
    ['a watch outranks a mute', { kind: 'new', away: true, muted: true, watched: true }, 'send', 'send_away', 1],
    ['already pushed', { kind: 'needs', away: true, alreadyPushed: true }, 'skip', 'already_pushed', 1],
    ['quiet hours hold a level 1 back', { kind: 'needs', away: true, prefs: { ...DEFAULT_PREFS, quiet: q } }, 'defer', 'quiet_hours', 1],
    ['quiet hours hold a level 2 back', { kind: 'new', away: true, ranSeconds: 900, prefs: { ...DEFAULT_PREFS, quiet: q } }, 'defer', 'quiet_hours', 2],
    ['outside quiet hours', { kind: 'needs', away: true, prefs: { ...DEFAULT_PREFS, quiet: { ...q, start: '18:00', end: '19:00' } } }, 'send', 'send_away', 1],
  ])('%s', (_name, over, action, reason, level) => {
    expect(d(over)).toEqual({ action, reason, level });
  });
});
