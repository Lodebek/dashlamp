/**
 * Chat tabs reported by the browser extension: who may write them, what is accepted, what the
 * Queue shows, read marks, staleness, and the rule that a tab is never listed twice.
 */
import { uuid } from '@dashlamp/core';
import { describe, expect, it } from 'vitest';
import { BROWSER_TAB_KEEP_SECONDS, MAX_BROWSERS_PER_ACCOUNT } from '../src/data/browser-tabs.js';
import { MAX_BROWSER_TABS } from '../src/routes/me-browser-tabs.js';
import { harness, session, type Harness } from './helpers.js';

const URL = '/api/v1/me/browser-tabs';
const BROWSER = '11111111-1111-4111-8111-111111111111';

interface Tab {
  tab_id: string;
  site: string;
  state: string;
  title: string;
  state_seconds_ago: number;
  ran_seconds?: number;
  seen: boolean;
  [k: string]: unknown;
}
const tab = (over: Partial<Tab> = {}): Tab => ({ tab_id: uuid(), site: 'Claude', state: 'working', title: 'Plan the garden', state_seconds_ago: 0, seen: false, ...over });
const report = (h: Harness, user: string, tabs: unknown[], over: Record<string, unknown> = {}) =>
  h.call('POST', URL, { as: { user }, body: { browser_id: BROWSER, browser_name: 'Chrome', device_name: 'Windows PC', tabs, ...over } });
const queue = async (h: Harness, user: string) => (await h.call('GET', '/api/v1/me/queue', { as: { user } })).body;

async function one(name = 'ann') {
  const h = await harness();
  const user = await h.user(name);
  return { h, user };
}

describe('who may report', () => {
  it('a signed-out caller and a PC token are refused, and nothing is stored', async () => {
    const { h, user } = await one();
    const pc = await h.pairPc(user);
    const body = { browser_id: BROWSER, browser_name: 'Chrome', device_name: 'PC', tabs: [tab()] };
    expect((await h.call('POST', URL, { body })).status).toBe(401);
    expect((await h.call('POST', URL, { as: { token: pc.token }, body })).status).toBe(401);
    expect(await h.sql('select 1 from public.browser_tabs')).toEqual([]);
  });

  it('a body that is not JSON is refused (a cross-site form cannot post here)', async () => {
    const { h, user } = await one();
    const r = await h.call('POST', URL, { as: { user }, rawBody: 'browser_id=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(r.status).toBe(415);
  });

  it('the wrapped body the hosted firewall needs is accepted', async () => {
    const { h, user } = await one();
    const inner = JSON.stringify({ browser_id: BROWSER, browser_name: 'Edge', device_name: 'PC', tabs: [tab({ title: 'Why does ../../ fail' })] });
    const r = await h.call('POST', URL, { as: { user }, body: { $b64: Buffer.from(inner).toString('base64url') } });
    expect(r.status).toBe(200);
    expect((await queue(h, user)).browser_sessions[0].title).toBe('Why does ../../ fail');
  });
});

describe('each account sees only its own', () => {
  it("another account neither sees, replaces, empties nor marks the first one's tabs", async () => {
    const { h, user: ann } = await one();
    const bob = await h.user('bob');
    const t = tab({ state: 'finished' });
    await report(h, ann, [t]);
    expect((await queue(h, bob)).browser_sessions).toEqual([]);
    // The same browser id and tab id, under Bob's sign-in: Bob gets rows of his own, Ann keeps hers.
    expect((await report(h, bob, [tab({ tab_id: t.tab_id, title: 'Bob' })])).status).toBe(200);
    expect((await report(h, bob, [])).status).toBe(200);
    const mine = (await queue(h, ann)).browser_sessions;
    expect(mine.map((s: any) => s.title)).toEqual(['Plan the garden']);
    const mark = await h.call('POST', `/api/v1/me/sessions/${t.tab_id}/mark`, { as: { user: bob }, body: { action: 'read', finished_at: mine[0].finished_at } });
    expect(mark.status).toBe(404);
    expect((await queue(h, ann)).browser_sessions[0].unread_since).not.toBeNull();
  });
});

describe('what is accepted', () => {
  it('refuses unknown fields, bad values, repeats and too many tabs', async () => {
    const { h, user } = await one();
    const bad: Array<[unknown[], Record<string, unknown>?]> = [
      [[tab({ url: 'https://example.invalid/chat/1' })]],
      [[tab({ messages: ['hello'] })]],
      [[tab({ tab_id: 'seven' })]],
      [[tab({ state: 'needs' })]],
      [[tab({ site: '' })]],
      [[tab({ site: '<script>' })]],
      [[tab({ title: 7 as unknown as string })]],
      [[tab({ state_seconds_ago: -1 })]],
      [[tab({ seen: 'yes' as unknown as boolean })]],
      [[tab({ tab_id: BROWSER }), tab({ tab_id: BROWSER })]],
      [Array.from({ length: MAX_BROWSER_TABS + 1 }, () => tab())],
      [[tab()], { browser_id: 'x' }],
      [[tab()], { browser_name: 'x'.repeat(21) }],
      [[tab()], { device_name: 'a\nb' }],
      [[tab()], { owner_id: 'bob' }],
    ];
    for (const [tabs, over] of bad) {
      const r = await report(h, user, tabs, over);
      expect(r.status, JSON.stringify([tabs.slice(0, 1), over])).toBe(400);
    }
    expect((await report(h, user, [tab({ title: 'x'.repeat(40_000) })])).status).toBe(413);
    expect(await h.sql('select 1 from public.browser_tabs')).toEqual([]);
  });

  it('cleans, scrubs and caps the title whatever the sender did', async () => {
    const { h, user } = await one();
    const key = `sk-ant-${'a1'.repeat(20)}`;
    await report(h, user, [tab({ title: `Debug\u202e this\nkey ${key}` }), tab({ title: 'y'.repeat(500) })]);
    const titles = (await queue(h, user)).browser_sessions.map((s: any) => s.title).sort();
    expect(titles[0]).toBe('Debug this key [REDACTED:anthropic-key]');
    expect(titles[1]).toHaveLength(100);
    expect(JSON.stringify(await h.sql('select * from public.browser_tabs'))).not.toContain(key);
  });

  it('is rate limited per account', async () => {
    const h = await harness({ config: { rateLimits: { browserTabs: { limit: 3, windowSeconds: 60 } } } });
    const ann = await h.user('ann');
    const bob = await h.user('bob');
    for (let i = 0; i < 3; i++) expect((await report(h, ann, [])).status).toBe(200);
    expect((await report(h, ann, [])).status).toBe(429);
    expect((await report(h, bob, [])).status).toBe(200);
  });

  it('keeps rows for a limited number of browsers', async () => {
    const { h, user } = await one();
    for (let i = 0; i < MAX_BROWSERS_PER_ACCOUNT + 2; i++) {
      h.advance(1);
      await report(h, user, [tab({ title: `browser ${i}` })], { browser_id: uuid() });
    }
    const titles = (await queue(h, user)).browser_sessions.map((s: any) => s.title);
    expect(titles).toHaveLength(MAX_BROWSERS_PER_ACCOUNT);
    expect(titles).not.toContain('browser 0');
  });
});

describe('what the Queue shows', () => {
  it('working, then finished and unread, keeping the finish time across uploads; closing removes it', async () => {
    const { h, user } = await one();
    const t = tab();
    await report(h, user, [t]);
    let s = (await queue(h, user)).browser_sessions[0];
    expect(s).toMatchObject({ session_id: t.tab_id, pc_device_id: BROWSER, adapter: 'browser', status: 'WORKING', finished_at: null, unread_since: null });
    expect(s.browser).toEqual({ site: 'Claude', browser_name: 'Chrome', device_name: 'Windows PC' });
    h.advance(60);
    await report(h, user, [{ ...t, state: 'finished', ran_seconds: 60 }]);
    const finishedAt = h.now();
    h.advance(30);
    await report(h, user, [{ ...t, state: 'finished', state_seconds_ago: 29, ran_seconds: 60 }]);
    s = (await queue(h, user)).browser_sessions[0];
    expect(s).toMatchObject({ status: 'IDLE', finished_at: finishedAt, unread_since: finishedAt, ran_seconds: 60, ready: false });
    await report(h, user, []);
    expect((await queue(h, user)).browser_sessions).toEqual([]);
  });

  it('a finish that was watched is not unread; looking at it later reads it', async () => {
    const { h, user } = await one();
    const a = tab({ state: 'finished', seen: true });
    const b = tab({ state: 'finished', title: 'Second' });
    await report(h, user, [a, b]);
    let rows = (await queue(h, user)).browser_sessions;
    expect(rows.find((s: any) => s.session_id === a.tab_id).unread_since).toBeNull();
    expect(rows.find((s: any) => s.session_id === b.tab_id).unread_since).not.toBeNull();
    await report(h, user, [a, { ...b, seen: true }]);
    rows = (await queue(h, user)).browser_sessions;
    expect(rows.map((s: any) => s.unread_since)).toEqual([null, null]);
  });

  it('the phone can mark it read and unread, and the next upload leaves that alone', async () => {
    const { h, user } = await one();
    const t = tab({ state: 'finished' });
    await report(h, user, [t]);
    const finished_at = (await queue(h, user)).browser_sessions[0].finished_at;
    const mark = (action: string, at = finished_at) => h.call('POST', `/api/v1/me/sessions/${t.tab_id}/mark`, { as: { user }, body: { action, finished_at: at } });
    expect((await mark('read', finished_at + 5)).status).toBe(409);
    expect((await mark('read')).body.unread_since).toBeNull();
    h.advance(10);
    await report(h, user, [t]);
    expect((await queue(h, user)).browser_sessions[0].unread_since).toBeNull();
    expect((await mark('unread')).body.unread_since).toBe(finished_at);
    expect((await h.call('POST', '/api/v1/me/marks/read-all', { as: { user }, body: {} })).body.marked).toBe(1);
    expect((await queue(h, user)).browser_sessions[0].unread_since).toBeNull();
  });

  it('moves the change counter when something shows differently, not for a heartbeat', async () => {
    const { h, user } = await one();
    const t = tab();
    await report(h, user, [t]);
    const first = (await queue(h, user)).mark;
    h.advance(200);
    await report(h, user, [{ ...t, state_seconds_ago: 200 }]);
    expect((await queue(h, user)).mark).toBe(first);
    await report(h, user, [{ ...t, title: 'Another title' }]);
    expect((await queue(h, user)).mark).toBeGreaterThan(first);
  });

  it('a working tab that stops reporting shows no signal, and a closed browser disappears', async () => {
    const { h, user } = await one();
    await report(h, user, [tab()]);
    h.advance(601);
    expect((await queue(h, user)).browser_sessions[0].status).toBe('UNRESPONSIVE');
    h.advance(BROWSER_TAB_KEEP_SECONDS);
    expect((await queue(h, user)).browser_sessions).toEqual([]);
    expect(await h.sql('select 1 from public.browser_tabs'), 'housekeeping removed the row').toEqual([]);
  });

  it('reaches no PC: a sync answer carries nothing about chat tabs', async () => {
    const { h, user } = await one();
    const pc = await h.pairPc(user);
    await report(h, user, [tab({ title: 'Only for the phone' })]);
    expect((await h.sync(pc)).text).not.toContain('Only for the phone');
  });
});

describe('the same tab is never listed twice', () => {
  /** What the PC program uploads for a tab Amberlight saw. */
  const fromPc = (project_slug: string, title: string) => session({ adapter: 'browser', project_slug, title, status: 'WORKING' });
  const listed = async (h: Harness, user: string) => {
    const q = await queue(h, user);
    return { pc: q.sessions.map((s: any) => `${s.project_slug}: ${s.title}`).sort(), ext: q.browser_sessions.map((s: any) => `${s.project_slug}: ${s.title}`).sort() };
  };

  it("the extension's row wins over the PC program's copy of the same site and title", async () => {
    const { h, user } = await one();
    const pc = await h.pairPc(user);
    await report(h, user, [tab(), tab({ site: 'Meta AI', title: 'Meta AI' })]);
    await h.sync(pc, { sessions: [fromPc('claude', 'Plan the garden'), fromPc('meta-ai', 'Meta AI'), fromPc('chatgpt', 'Plan the garden'), session({ title: 'Plan the garden' })] });
    expect(await listed(h, user)).toEqual({ pc: ['chatgpt: Plan the garden', 'dashlamp: Plan the garden'], ext: ['claude: Plan the garden', 'meta-ai: Meta AI'] });
  });

  it('hides one copy per tab: a second tab elsewhere with the same title stays', async () => {
    const { h, user } = await one();
    const pc = await h.pairPc(user);
    await report(h, user, [tab({ title: 'Claude' })]);
    await h.sync(pc, { sessions: [fromPc('claude', 'Claude'), fromPc('claude', 'Claude')] });
    expect((await listed(h, user)).pc).toEqual(['claude: Claude']);
  });

  it('a browser that went quiet hides nothing, and with no extension the PC copy shows as before', async () => {
    const { h, user } = await one();
    const pc = await h.pairPc(user);
    await h.sync(pc, { sessions: [fromPc('claude', 'Plan the garden')] });
    expect((await listed(h, user)).pc).toEqual(['claude: Plan the garden']);
    await report(h, user, [tab()]);
    expect((await listed(h, user)).pc).toEqual([]);
    h.advance(700);
    await h.sync(pc, { sessions: [fromPc('claude', 'Plan the garden')] });
    expect((await listed(h, user)).pc).toEqual(['claude: Plan the garden']);
  });
});
