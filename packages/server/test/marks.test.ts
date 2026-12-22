/**
 * The account change counter: what moves it, what must not, who can read it, and how the host is
 * told its cached copy is behind.
 *
 * The point of the counter is that the hosted database can sleep. That only works if ordinary
 * "anything new?" traffic leaves the counter alone, and if two PCs on one account can never keep
 * each other awake by reacting to each other's check-ins.
 */
import { describe, expect, it } from 'vitest';
import { deleteDevUser } from '../src/data/platform.js';
import { markKeyFor, ownerFromMarkKey } from '../src/mark-key.js';
import { LOOK_RENEW_BELOW_SECONDS, LOOK_SECONDS } from '../src/data/marks.js';
import { KNOCK_GRACE_SECONDS } from '../src/reach.js';
import { harness, PEPPER, session, wait, type Harness, type Pc } from './helpers.js';

const dbMark = async (h: Harness, user: string): Promise<number> =>
  Number((await h.sql<{ mark: string }>('select mark from public.account_marks where owner_id = $1', [user]))[0]?.mark ?? 0);

async function cached(h: Harness, key: string) {
  return h.call('GET', `/api/v1/mark/${key}`);
}

async function person(h: Harness, name: string) {
  const user = await h.user(name);
  const pc = await h.pairPc(user);
  const phone = await h.pairPhone(user);
  const s = session();
  const w = wait(s.session_id);
  return { user, pc, phone, s, w };
}

describe('the key', () => {
  it('names its account, and only if this server made it', async () => {
    const key = await markKeyFor('user-1', PEPPER);
    expect(key).toMatch(/^[A-Za-z0-9_-]+\.[0-9a-f]{32}$/);
    expect(await ownerFromMarkKey(key, PEPPER)).toBe('user-1');
    expect(await ownerFromMarkKey(key, PEPPER + 'x')).toBeNull();
    const [id, mac] = key.split('.') as [string, string];
    const flipped = mac.slice(0, -1) + (mac.endsWith('0') ? '1' : '0');
    for (const bad of ['', 'x', id, `${id}.`, `${id}.${flipped}`, `${Buffer.from('user-2').toString('base64url')}.${mac}`, `${id}.${mac}00`, `${id}=.${mac}`, `../${key}`]) {
      expect(await ownerFromMarkKey(bad, PEPPER), bad).toBeNull();
    }
  });

  it('a made-up key is refused without one database call', async () => {
    const h = await harness();
    await h.user('someone');
    h.spy.reset();
    for (const bad of ['nope', `${Buffer.from('someone').toString('base64url')}.${'0'.repeat(32)}`]) {
      const r = await cached(h, bad);
      expect(r.status).toBe(404);
      expect(r.body.errorCode).toBe('no_such_counter');
    }
    expect(h.spy.count).toBe(0);
  });

  it("one account's key reads only that account's counter", async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    const b = await person(h, 'bob');
    const before = await dbMark(h, b.user);
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    expect(await dbMark(h, b.user)).toBe(before);
    const keyA = (await h.sync(a.pc, { sessions: [a.s], waits: [a.w] })).body.mark_key;
    const keyB = (await h.sync(b.pc)).body.mark_key;
    expect(keyA).not.toBe(keyB);
    expect((await cached(h, keyA)).body.mark).toBe(await dbMark(h, a.user));
    expect((await cached(h, keyB)).body.mark).toBe(await dbMark(h, b.user));
  });
});

describe('what moves the counter', () => {
  it('a new wait, a reply, its delivery, a new phone and a rule each move it', async () => {
    const h = await harness();
    const p = await person(h, 'mover');
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['a session starts waiting', () => h.sync(p.pc, { sessions: [p.s], waits: [p.w] })],
      [
        'the phone sends a reply',
        async () => {
          const signed = await h.sign(p.phone, { pcId: p.pc.pcId, sessionId: p.s.session_id, waitEventId: p.w.wait_event_id });
          const r = await h.call('POST', '/api/v1/me/replies', { as: { user: p.user }, body: signed });
          expect(r.status, r.text).toBe(201);
          return r;
        },
      ],
      [
        'the PC reports it delivered',
        async () => {
          const replies = (await h.call('GET', '/api/v1/pc/replies', { as: { token: p.pc.token } })).body.replies;
          expect(replies).toHaveLength(1);
          return h.sync(p.pc, { sessions: [p.s], waits: [p.w], acks: [{ reply_id: replies[0].envelope.reply_id, result: 'delivered' }] });
        },
      ],
      ['another phone is paired', () => h.pairPhone(p.user, 'Tablet')],
      ['a rule is written', () => h.call('POST', '/api/v1/me/rules', { as: { user: p.user }, body: { body: 'Never push to main.' } })],
      ['the session stops waiting', () => h.sync(p.pc, { sessions: [{ ...p.s, status: 'WORKING' }], waits: [] })],
      ['the PC says the person is back', () => h.sync(p.pc, { away: false, sessions: [{ ...p.s, status: 'WORKING' }], waits: [] })],
    ];
    for (const [what, step] of steps) {
      const before = await dbMark(h, p.user);
      await step();
      expect(await dbMark(h, p.user), what).toBeGreaterThan(before);
    }
  });

  it('the same state sent again, a poll for replies and a look at the queue do not move it', async () => {
    const h = await harness();
    const p = await person(h, 'steady');
    await h.sync(p.pc, { sessions: [p.s], waits: [p.w] });
    const before = await dbMark(h, p.user);
    for (let i = 0; i < 3; i++) {
      h.advance(120);
      await h.sync(p.pc, { sessions: [p.s], waits: [p.w] });
      await h.call('GET', '/api/v1/pc/replies', { as: { token: p.pc.token } });
      await h.call('GET', '/api/v1/me/queue', { as: { user: p.user } });
      await h.call('GET', '/api/v1/me/rules', { as: { user: p.user } });
    }
    expect(await dbMark(h, p.user)).toBe(before);
  });

  it('two PCs on one account checking in do not move it for each other', async () => {
    const h = await harness();
    const user = await h.user('two-pcs');
    const a: Pc = await h.pairPc(user, 'Desk');
    const b: Pc = await h.pairPc(user, 'Laptop');
    const sa = session();
    const sb = session();
    await h.sync(a, { sessions: [sa], waits: [] });
    await h.sync(b, { sessions: [sb], waits: [] });
    const before = await dbMark(h, user);
    for (let i = 0; i < 5; i++) {
      h.advance(3);
      await h.sync(a, { sessions: [sa], waits: [] });
      await h.sync(b, { sessions: [sb], waits: [] });
    }
    expect(await dbMark(h, user)).toBe(before);
  });

  it('a sync and the queue both say where the counter stands and give the same key', async () => {
    const h = await harness();
    const p = await person(h, 'reader');
    const sync = (await h.sync(p.pc, { sessions: [p.s], waits: [p.w] })).body;
    expect(sync.mark).toBe(await dbMark(h, p.user));
    expect(sync.mark).toBeGreaterThan(0);
    const queue = (await h.call('GET', '/api/v1/me/queue', { as: { user: p.user } })).body;
    expect(queue.mark).toBe(sync.mark);
    expect(queue.mark_key).toBe(sync.mark_key);
    const poll = (await h.call('GET', '/api/v1/pc/replies', { as: { token: p.pc.token } })).body;
    expect(poll.mark).toBe(sync.mark);
    expect(poll.mark_key).toBe(sync.mark_key);
    expect((await cached(h, sync.mark_key)).body).toEqual({ ok: true, mark: sync.mark });
  });

  it('an account can still be deleted, counter and all', async () => {
    const h = await harness();
    const p = await person(h, 'leaver');
    await h.sync(p.pc, { sessions: [p.s], waits: [p.w] });
    await deleteDevUser(h.db, p.user);
    expect(await h.sql('select 1 from public.account_marks where owner_id = $1', [p.user])).toEqual([]);
    expect(await h.sql('select 1 from public.devices where owner_id = $1', [p.user])).toEqual([]);
  });
});

describe('telling the host its cached copy is behind', () => {
  async function setup() {
    const calls: Array<[string, number]> = [];
    const h = await harness({ onMarkBehind: (owner, mark) => void calls.push([owner, mark]) });
    const p = await person(h, 'cache');
    calls.length = 0;
    return { h, p, calls };
  }
  const withMark = (n: number) => ({ 'x-dashlamp-mark': String(n) });

  it('a client that is up to date causes nothing', async () => {
    const { h, p, calls } = await setup();
    const mark = await dbMark(h, p.user);
    await h.call('GET', '/api/v1/me/queue', { as: { user: p.user }, headers: withMark(mark) });
    await h.call('GET', '/api/v1/pc/replies', { as: { token: p.pc.token }, headers: withMark(mark) });
    expect(calls).toEqual([]);
  });

  it('a change made by the request itself is reported, with the new value', async () => {
    const { h, p, calls } = await setup();
    const mark = await dbMark(h, p.user);
    const r = await h.call('POST', '/api/v1/pc/sync', {
      as: { token: p.pc.token },
      headers: withMark(mark),
      body: { away: true, sessions: [p.s], waits: [p.w], acks: [], have_event_seq: 0 },
    });
    expect(calls).toEqual([[p.user, r.body.mark]]);
    expect(r.body.mark).toBeGreaterThan(mark);
  });

  it('a client whose cached copy missed a change gets it healed on its next request, even a read', async () => {
    const { h, p, calls } = await setup();
    const stale = await dbMark(h, p.user);
    await h.sql('update public.account_marks set mark = mark + 5 where owner_id = $1', [p.user]); // a change nobody announced
    await h.call('GET', '/api/v1/me/queue', { as: { user: p.user }, headers: withMark(stale) });
    expect(calls).toEqual([[p.user, stale + 5]]);
  });

  it('a client that says nothing: reported when the counter moved, never otherwise', async () => {
    const { h, p, calls } = await setup();
    await h.call('GET', '/api/v1/me/queue', { as: { user: p.user } });
    expect(calls).toEqual([]);
    await h.sync(p.pc, { sessions: [p.s], waits: [p.w] });
    expect(calls).toHaveLength(1);
    await h.sync(p.pc, { sessions: [p.s], waits: [p.w] }); // the same again: no news
    await h.call('GET', '/api/v1/me/queue', { as: { user: p.user } });
    expect(calls).toHaveLength(1);
  });

  it('a read that moves the counter itself (a knock) is reported, so the PC can hear it', async () => {
    const { h, p, calls } = await setup();
    await h.sync(p.pc, { sessions: [p.s], waits: [p.w] });
    calls.length = 0;
    h.advance(601);
    const q = await h.call('GET', '/api/v1/me/queue', { as: { user: p.user } });
    expect(q.body.pcs[0].reach).toBe('checking');
    const after = await dbMark(h, p.user);
    expect(calls).toEqual([[p.user, after]]);
    // The answer itself names the value from before its own knock (the counter is read first).
    expect(q.body.mark).toBe(after - 1);
  });

  it('a refused request, a junk header and a failing host never break anything', async () => {
    const calls: number[] = [];
    const h = await harness({
      onMarkBehind: () => {
        calls.push(1);
        throw new Error('cache is down');
      },
    });
    const p = await person(h, 'robust');
    calls.length = 0;
    expect((await h.call('POST', '/api/v1/pc/sync', { as: { token: 'not-a-token' }, body: {} })).status).toBe(401);
    expect(calls).toEqual([]);
    const junk = await h.call('GET', '/api/v1/me/queue', { as: { user: p.user }, headers: { 'x-dashlamp-mark': '12; drop table' } });
    expect(junk.status).toBe(200);
    expect(calls).toEqual([]); // not a number: treated as a client that said nothing, and this is a read
    const r = await h.sync(p.pc, { sessions: [p.s], waits: [p.w] });
    expect(r.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it('reading the counter itself reports nothing and runs no housekeeping', async () => {
    const { h, p, calls } = await setup();
    const key = (await h.sync(p.pc)).body.mark_key;
    calls.length = 0;
    h.advance(3600);
    h.spy.reset();
    expect((await cached(h, key)).status).toBe(200);
    expect(h.spy.count).toBe(1);
    expect(calls).toEqual([]);
  });
});

describe('asking a quiet PC to check in (the knock)', () => {
  const queue = async (h: Harness, user: string) => (await h.call('GET', '/api/v1/me/queue', { as: { user } })).body;
  const reach = (q: { pcs: { reach: string }[] }) => q.pcs.map((p) => p.reach);

  it('a PC that checked in lately is online and nobody is asked anything', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    const before = await dbMark(h, a.user);
    h.advance(600);
    const q = await queue(h, a.user);
    expect(reach(q)).toEqual(['online']);
    expect(q.reach_recheck_at).toBeNull();
    expect(await dbMark(h, a.user)).toBe(before);
  });

  it('a PC that never checked in is never asked', async () => {
    const h = await harness();
    const user = await h.user('ann');
    await h.pairPc(user);
    const before = await dbMark(h, user);
    h.advance(5000);
    const q = await queue(h, user);
    expect(reach(q)).toEqual(['never_synced']);
    expect(await dbMark(h, user)).toBe(before);
  });

  it('an old check-in: the first look knocks once, says "checking", and says when to look again', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    const before = await dbMark(h, a.user);
    h.advance(601);
    const q = await queue(h, a.user);
    expect(reach(q)).toEqual(['checking']);
    expect(await dbMark(h, a.user)).toBe(before + 1);
    // The counter is read before anything else, so this answer names the value from before its
    // own knock. The page sees the counter move and reads once more, which is the safe side.
    expect(q.mark).toBe(before);
    expect(q.reach_recheck_at).toBe(h.now() + KNOCK_GRACE_SECONDS + 1);
    // A second page looking a moment later does not knock again.
    h.advance(10);
    const q2 = await queue(h, a.user);
    expect(reach(q2)).toEqual(['checking']);
    expect(q2.mark).toBe(before + 1);
  });

  it('the PC answering makes it online and moves the counter once, so the page reads again', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    h.advance(601);
    await queue(h, a.user);
    const knocked = await dbMark(h, a.user);
    h.advance(5);
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] }); // nothing new to say: only the check-in
    expect(await dbMark(h, a.user)).toBe(knocked + 1);
    const q = await queue(h, a.user);
    expect(reach(q)).toEqual(['online']);
    expect(q.reach_recheck_at).toBeNull();
    // Answered: its later check-ins are no news again.
    h.advance(5);
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    expect(await dbMark(h, a.user)).toBe(knocked + 1);
  });

  it('a reply poll answers a knock too', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    h.advance(601);
    await queue(h, a.user);
    const knocked = await dbMark(h, a.user);
    await h.call('GET', '/api/v1/pc/replies', { as: { token: a.pc.token } });
    expect(await dbMark(h, a.user)).toBe(knocked + 1);
    expect(reach(await queue(h, a.user))).toEqual(['online']);
  });

  it('no answer within the grace period: unreachable, and asked again only after five minutes', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    h.advance(601);
    await queue(h, a.user);
    const knocked = await dbMark(h, a.user);
    h.advance(KNOCK_GRACE_SECONDS + 1);
    const q = await queue(h, a.user);
    expect(reach(q)).toEqual(['unreachable']);
    expect(q.reach_recheck_at).toBeNull();
    expect(q.mark).toBe(knocked);
    h.advance(100);
    expect((await queue(h, a.user)).mark).toBe(knocked);
    h.advance(200);
    const again = await queue(h, a.user);
    expect(await dbMark(h, a.user)).toBe(knocked + 1);
    expect(reach(again)).toEqual(['checking']);
  });

  it('two PCs: each answers a knock once and then they leave each other alone', async () => {
    const h = await harness();
    const user = await h.user('ann');
    const one = await h.pairPc(user);
    const two = await h.pairPc(user);
    const s1 = session();
    const s2 = session();
    await h.sync(one, { sessions: [s1] });
    await h.sync(two, { sessions: [s2] });
    h.advance(601);
    await queue(h, user);
    const knocked = await dbMark(h, user);
    await h.sync(one, { sessions: [s1] });
    await h.sync(two, { sessions: [s2] });
    expect(await dbMark(h, user)).toBe(knocked + 2);
    for (let i = 0; i < 4; i++) {
      h.advance(3);
      await h.sync(one, { sessions: [s1] });
      await h.sync(two, { sessions: [s2] });
    }
    expect(await dbMark(h, user)).toBe(knocked + 2);
    expect(reach(await queue(h, user))).toEqual(['online', 'online']);
  });

  it('a removed PC is not asked and does not hold the page in "checking"', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    await h.sql('update public.devices set revoked_at = now() where id = $1', [a.pc.pcId]);
    const before = await dbMark(h, a.user);
    h.advance(601);
    const q = await queue(h, a.user);
    expect(q.mark).toBe(before);
    expect(q.reach_recheck_at).toBeNull();
  });
});

describe('the counter never vouches for what an answer does not carry', () => {
  // Found December 20 by the both-ends run: an answer took 23 seconds to reach the PC instead
  // of 3. The server read the counter AFTER the list of replies, so a reply that landed in
  // between was counted but not handed over, and the PC believed it was up to date.
  //
  // Each test lets "something changes" happen at the worst moment, right after a list is read,
  // and checks that the counter in the answer is from before that change. The PC or page then
  // sees the counter move and asks again, which is the only safe outcome.
  const bump = (h: Harness, user: string) => h.sql('update public.account_marks set mark = mark + 1 where owner_id = $1', [user]);

  /** Runs `then` once, right after the first top-level query whose text matches. */
  function afterQuery(h: Harness, match: RegExp, then: () => Promise<unknown>): () => boolean {
    const original = h.spy.query.bind(h.spy);
    let done = false;
    h.spy.query = (async (sql: string, params?: readonly unknown[]) => {
      const result = await original(sql, params);
      if (!done && match.test(sql)) {
        done = true;
        await then();
      }
      return result;
    }) as typeof h.spy.query;
    return () => done;
  }

  it('the reply poll: a change right after the replies are listed is not covered', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    const happened = afterQuery(h, /from public\.pending_replies[\s\S]*status = 'queued'/, () => bump(h, a.user));
    const r = await h.call('GET', '/api/v1/pc/replies', { as: { token: a.pc.token } });
    expect(happened()).toBe(true);
    expect(r.body.mark).toBeLessThan(await dbMark(h, a.user));
  });

  it('the sync: a change right after its transaction is not covered', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    const original = h.spy.transaction.bind(h.spy);
    let done = false;
    h.spy.transaction = (async <R>(fn: Parameters<typeof original>[0]) => {
      const result = await original(fn);
      if (!done) {
        done = true;
        await bump(h, a.user);
      }
      return result as R;
    }) as typeof h.spy.transaction;
    const r = await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    expect(done).toBe(true);
    expect(r.body.mark).toBeLessThan(await dbMark(h, a.user));
  });

  it('the queue: a change right after the PCs are listed is not covered', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    const happened = afterQuery(h, /from public\.devices[\s\S]*kind = 'pc'/, () => bump(h, a.user));
    const q = await h.call('GET', '/api/v1/me/queue', { as: { user: a.user } });
    expect(happened()).toBe(true);
    expect(q.body.mark).toBeLessThan(await dbMark(h, a.user));
  });

  it('with nothing changing in between, the answer names the counter as it stands', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await h.sync(a.pc, { sessions: [a.s], waits: [a.w] });
    const now = await dbMark(h, a.user);
    expect((await h.call('GET', '/api/v1/pc/replies', { as: { token: a.pc.token } })).body.mark).toBe(now);
    expect((await h.sync(a.pc, { sessions: [a.s], waits: [a.w] })).body.mark).toBe(now);
    expect((await h.call('GET', '/api/v1/me/queue', { as: { user: a.user } })).body.mark).toBe(now);
  });
});

describe('someone is looking', () => {
  const look = (h: Harness, user: string) => h.call('POST', '/api/v1/me/looking', { as: { user }, body: {} });
  const lookingUntil = async (h: Harness, user: string): Promise<number | null> => {
    const r = await h.sql<{ t: string | null }>('select floor(extract(epoch from looking_until)) as t from public.account_marks where owner_id = $1', [user]);
    return r[0]?.t === null || r[0]?.t === undefined ? null : Number(r[0].t);
  };

  it('needs a signed-in person', async () => {
    const h = await harness();
    const r = await h.call('POST', '/api/v1/me/looking', { body: {} });
    expect(r.status).toBe(401);
  });

  it('notes the time, moves the counter once, and tells the PC how long is left in its next sync', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    const first = await h.sync(a.pc);
    expect(first.body.looking_for_seconds).toBe(0);
    const before = await dbMark(h, a.user);
    const r = await look(h, a.user);
    expect(r.status).toBe(200);
    expect(r.body.looking_until).toBe(h.now() + LOOK_SECONDS);
    expect(await lookingUntil(h, a.user)).toBe(h.now() + LOOK_SECONDS);
    expect(await dbMark(h, a.user)).toBe(before + 1);
    // The PC hears of it in its next sync and the reply poll, as seconds left.
    h.advance(10);
    expect((await h.sync(a.pc)).body.looking_for_seconds).toBe(LOOK_SECONDS - 10);
    const polled = await h.call('GET', '/api/v1/pc/replies', { as: { token: a.pc.token } });
    expect(polled.body.looking_for_seconds).toBe(LOOK_SECONDS - 10);
    // And it runs out by itself.
    h.advance(LOOK_SECONDS);
    expect((await h.sync(a.pc)).body.looking_for_seconds).toBe(0);
  });

  it('a page that says so again and again writes nothing until the last one is nearly used up', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await look(h, a.user);
    const started = await dbMark(h, a.user);
    const until = await lookingUntil(h, a.user);
    h.advance(LOOK_SECONDS - LOOK_RENEW_BELOW_SECONDS - 1); // still more than the renewal threshold left
    const again = await look(h, a.user);
    expect(again.body.looking_until).toBe(until);
    expect(await dbMark(h, a.user)).toBe(started);
    h.advance(2); // now below the threshold: renewed, and the PC is told with one more move
    const renewed = await look(h, a.user);
    expect(renewed.body.looking_until).toBe(h.now() + LOOK_SECONDS);
    expect(await dbMark(h, a.user)).toBe(started + 1);
  });

  it('is only about this account', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    const b = await person(h, 'bob');
    const bBefore = await dbMark(h, b.user);
    await look(h, a.user);
    expect(await dbMark(h, b.user)).toBe(bBefore);
    expect((await h.sync(b.pc)).body.looking_for_seconds).toBe(0);
    expect((await h.sync(a.pc)).body.looking_for_seconds).toBe(LOOK_SECONDS);
  });

  it('carries nothing but a number of seconds: no way to make the PC do anything', async () => {
    const h = await harness();
    const a = await person(h, 'ann');
    await look(h, a.user);
    const body = (await h.sync(a.pc)).body;
    expect(typeof body.looking_for_seconds).toBe('number');
    const r = await look(h, a.user);
    expect(Object.keys(r.body).sort()).toEqual(['looking_until', 'ok']);
  });
});

