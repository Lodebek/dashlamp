/**
 * The attention model, both ends real (no model calls): the real PC program reads status files like the
 * ones Amberlight writes, a real Chrome shows the Queue. Data is shaped like the owner's setup: about
 * fifteen sessions, most of them old and idle, a few lit. All titles are made up.
 *
 *   npm run e2e -w @dashlamp/e2e -- test/attention.test.ts
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';
import { hookCall } from '../src/standin.js';
import { startStack, text, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
let s: Stack;
let marksDir = '';
let seenFile = '';

const hoursAgo = (h: number): number => Date.now() - Math.round(h * 3600_000);
const put = (id: string, body: object): void => {
  const file = path.join(s.amberlightDir, `${id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(body));
  fs.renameSync(`${file}.tmp`, file);
};
const claude = (id: string, over: object): object => ({ session: id, project: 'work', projectDir: 'C:\\work\\x', entry: 'cli', pid: process.pid, detail: '', asks: false, question: '', event: 'Stop', ...over });

const summary = async (): Promise<string> => ((await s.page.locator('#queue-summary').count()) ? (await s.page.locator('#queue-summary').innerText()).replace(/\s+/g, ' ') : '');
const group = async (heading: RegExp): Promise<string> => {
  const region = s.page.locator('section', { has: s.page.getByRole('heading', { name: heading }) }).first();
  return (await region.count()) > 0 ? (await region.innerText()).replace(/\s+/g, ' ') : '';
};
const inGroup = async (heading: RegExp, title: string): Promise<boolean> => (await group(heading)).includes(title);
const rowOf = (title: string) => s.page.locator('li', { has: s.page.locator('a[href^="/app/session/"]', { hasText: title }) }).first();
const marks = (): Array<{ name: string; body: string }> =>
  fs.existsSync(marksDir) ? fs.readdirSync(marksDir).map((name) => ({ name, body: fs.readFileSync(path.join(marksDir, name), 'utf8') })) : [];

interface Fleet {
  newA: { id: string; ts: number; title: string };
  newB: { id: string; ts: number; title: string };
  failed: { id: string; ts: number; title: string };
  asks: { id: string; title: string };
}

describe.skipIf(!ON)('attention: Needs you, Failed, New results, Working, Idle', () => {
  const fleet = {} as Fleet;

  beforeAll(async () => {
    s = await startStack();
    marksDir = path.join(path.dirname(s.amberlightDir), 'marks');
    seenFile = path.join(path.dirname(s.amberlightDir), 'seen.txt');
    const seen: string[] = [];
    // Eight old finished sessions the person has already read, and three old browser chats.
    for (let n = 0; n < 8; n++) {
      const id = randomUUID();
      const ts = hoursAgo(20 + n * 9);
      put(id, claude(id, { projectDir: `C:\\work\\old${n}`, project: `old${n}`, state: 'done', task: `Old task number ${n + 1} of the archive`, since: ts - 900_000, ts, ran: 300 }));
      seen.push(`${id} ${ts}`);
    }
    ['Plan the Lisbon trip', 'Compare three standing desks', 'Draft a thank-you note'].forEach((task, n) => {
      const ts = hoursAgo(30 + n);
      put(`browser-4242-${n + 1}`, { session: `browser-4242-${n + 1}`, project: 'Claude', projectDir: '', entry: 'browser', pid: process.pid, state: 'done', detail: '', task, since: ts, ts, tab: n + 1, win: 1, browser: 'Chrome', tabTitle: task, seen: true });
    });
    const mk = (title: string, hours: number, over: object): { id: string; ts: number; title: string } => {
      const id = randomUUID();
      const ts = hoursAgo(hours);
      put(id, claude(id, { projectDir: `C:\\work\\${title.split(' ')[0]!.toLowerCase()}`, project: title.split(' ')[0]!.toLowerCase(), task: title, since: ts, ts, ...over }));
      return { id, ts, title };
    };
    fleet.newA = mk('Nightly benchmark results', 3, { state: 'done', ran: 32400 });
    fleet.newB = mk('Summarise the survey answers', 0.5, { state: 'done', ran: 90 });
    fleet.failed = mk('Rebuild the search index', 2, { state: 'failed', ran: 410 });
    {
      const id = randomUUID();
      const ts = hoursAgo(1);
      put(id, claude(id, { projectDir: 'C:\\work\\garden', project: 'garden', state: 'done', asks: true, question: 'Should the new beds go along the north fence?', task: 'Lay out the garden beds', since: ts, ts }));
      fleet.asks = { id, title: 'Lay out the garden beds' };
    }
    {
      const id = randomUUID();
      put(id, claude(id, { projectDir: 'C:\\work\\ledger', project: 'ledger', state: 'working', task: 'Reconcile the March ledger', since: hoursAgo(0.2), ts: Date.now() - 20_000 }));
    }
    fs.writeFileSync(seenFile, seen.join('\r\n'));
    await s.page.setViewportSize({ width: 390, height: 844 });
    await s.page.goto(`${WEB}/app`);
    await until(async () => (await s.page.locator('a[href^="/app/session/"]').count()) >= 15, 'all fifteen sessions to be listed', 90_000);
  });

  afterAll(async () => {
    await s?.stop();
  });

  it('puts every session where it belongs and says so in one line', async () => {
    await until(async () => /1 needs you/.test(await summary()), 'the summary line', 30_000);
    const line = await summary();
    expect(line).toContain('1 needs you');
    expect(line).toContain('1 failed');
    expect(line).toContain('2 new');
    expect(await inGroup(/^Needs you/, fleet.asks.title)).toBe(true);
    expect(await inGroup(/^Failed/, fleet.failed.title)).toBe(true);
    expect(await inGroup(/^New results/, fleet.newA.title)).toBe(true);
    expect(await inGroup(/^New results/, fleet.newB.title)).toBe(true);
    expect(await inGroup(/^Working/, 'Reconcile the March ledger')).toBe(true);
    expect(await inGroup(/^Idle/, 'Old task number 1')).toBe(true);
    expect(await inGroup(/^Idle/, 'Plan the Lisbon trip')).toBe(true);
    // The longest wait comes first inside a lit group, and every lit row says why and since when.
    const results = await group(/^New results/);
    expect(results.indexOf(fleet.newA.title)).toBeLessThan(results.indexOf(fleet.newB.title));
    expect(results).toMatch(/Finished 3 h ago/);
    expect(results).toContain('ran 9 h');
    expect(await group(/^Failed/)).toMatch(/Failed|FAILED/);
    expect(await group(/^Needs you/)).toMatch(/Asked/);
  });

  it('a finished session stays under New results after opening the Queue and after opening its page and leaving at once', async () => {
    await s.page.goto(`${WEB}/app`);
    await sleep(2500);
    expect(await inGroup(/^New results/, fleet.newB.title)).toBe(true);
    await s.page.locator('a[href^="/app/session/"]').filter({ hasText: fleet.newB.title }).first().click();
    await s.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await sleep(800);
    await s.page.goBack();
    await s.page.waitForURL(/\/app$/, { timeout: 30_000 });
    await sleep(6500);
    expect(await inGroup(/^New results/, fleet.newB.title)).toBe(true);
    expect(await summary()).toContain('2 new');
    expect(marks()).toEqual([]);
  });

  it('Mark read on a phone moves it to Idle at once and asks Amberlight (a marks request); Mark unread brings it back', async () => {
    await rowOf(fleet.newB.title).getByRole('button', { name: 'Mark read' }).click();
    await until(async () => await inGroup(/^Idle/, fleet.newB.title), 'the session to move to Idle', 10_000);
    expect(await inGroup(/^New results/, fleet.newB.title)).toBe(false);
    expect(await summary()).toContain('1 new');
    const sent = await until(() => (marks().length ? marks() : undefined), 'a marks request on the PC', 60_000);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.name).toMatch(/\.txt$/);
    expect(sent[0]!.body).toBe(`read ${fleet.newB.id} ${fleet.newB.ts}\n`);
    // It stays read while Amberlight (absent here) has not caught up.
    await sleep(4000);
    expect(await inGroup(/^Idle/, fleet.newB.title)).toBe(true);
    // Nothing of DashLamp writes seen.txt.
    expect(fs.readFileSync(seenFile, 'utf8')).not.toContain(fleet.newB.id);

    const row = rowOf(fleet.newB.title);
    await row.getByRole('button', { name: /More actions/ }).click();
    await s.page.getByRole('menuitem', { name: /Mark unread/ }).or(s.page.getByRole('button', { name: /^Mark unread/ })).first().click();
    await until(async () => await inGroup(/^New results/, fleet.newB.title), 'the session to come back under New results', 15_000);
    await until(() => marks().some((m) => m.body === `unread ${fleet.newB.id} ${fleet.newB.ts}\n`), 'the unread request', 60_000);
    expect(await summary()).toContain('2 new');
  });

  it('a seen.txt line written on the PC moves the session to Idle on the phone', async () => {
    fs.appendFileSync(seenFile, `\r\n${fleet.newA.id} ${fleet.newA.ts}`);
    await until(async () => await inGroup(/^Idle/, fleet.newA.title), 'the session to move to Idle after seen.txt changed', 60_000);
    expect(await inGroup(/^New results/, fleet.newA.title)).toBe(false);
    expect(await summary()).toContain('1 new');
  });

  it('Needs you is never cleared by a mark, and Mark all read leaves it alone; Mark all read clears results and failures', async () => {
    expect(await rowOf(fleet.asks.title).getByRole('button', { name: 'Mark read' }).count()).toBe(0);
    await s.page.getByRole('button', { name: /Mark all read/ }).first().click();
    await until(async () => !(await summary()).includes('new'), 'no new results', 15_000);
    expect(await summary()).toContain('1 needs you');
    expect(await inGroup(/^Needs you/, fleet.asks.title)).toBe(true);
    // A read failure is no longer lit: it is Idle now, like any read result.
    expect(await inGroup(/^Idle/, fleet.failed.title)).toBe(true);
    expect(await summary()).not.toContain('failed');
    await sleep(3000);
    expect(await inGroup(/^Needs you/, fleet.asks.title)).toBe(true);
    // A forged mark for the question's session is refused by the server (not markable).
    const res = await s.page.evaluate(async ({ api, id }) => {
      const r = await fetch(`${api}/api/v1/me/sessions/${id}/mark`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', body: JSON.stringify({ action: 'read', finished_at: 1 }) });
      return r.status;
    }, { api: WEB, id: fleet.asks.id });
    expect([404, 409, 401, 400]).toContain(res);
    expect(await inGroup(/^Needs you/, fleet.asks.title)).toBe(true);
  });
});

/** Sessions only DashLamp's own hooks track (this is how a stranger without Amberlight uses it). */
describe.skipIf(!ON)('attention without Amberlight: DashLamp\'s own record', () => {
  let t: Stack;
  const ids: string[] = [];

  async function finished(name: string, prompt: string, extraStatus?: object): Promise<{ id: string; common: Record<string, string>; file: string }> {
    const id = randomUUID();
    const file = path.join(t.home, `${id}.jsonl`);
    const at = (m: number): string => new Date(Date.now() - (10 - m) * 60_000).toISOString();
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: 'user', turnOrigin: 'human', timestamp: at(0), message: { role: 'user', content: prompt } }),
        JSON.stringify({ type: 'assistant', timestamp: at(2), message: { role: 'assistant', content: [{ type: 'text', text: 'All of the made-up work is finished.' }] } }),
      ].join('\n') + '\n',
    );
    const common = { session_id: id, transcript_path: file, cwd: `C:\\work\\${name}` };
    await hookCall(t.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
    await hookCall(t.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt }).done;
    await hookCall(t.home, 'Stop', { ...common, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'All of the made-up work is finished.' }, ['--mode', 'block']).done;
    ids.push(id);
    void extraStatus;
    return { id, common, file };
  }

  const g = async (heading: RegExp): Promise<string> => {
    const region = t.page.locator('section', { has: t.page.getByRole('heading', { name: heading }) }).first();
    return (await region.count()) > 0 ? (await region.innerText()).replace(/\s+/g, ' ') : '';
  };

  beforeAll(async () => {
    t = await startStack();
    await t.page.setViewportSize({ width: 390, height: 844 });
  });
  afterAll(async () => {
    await t?.stop();
  });

  it('a finished turn is New results; opening the page and leaving does not clear it; reading to the end does, and a restart keeps the answer', async () => {
    const a = await finished('solo', 'SOLO-A write the made-up quarterly notes');
    await t.page.goto(`${WEB}/app`);
    await until(async () => (await g(/^New results/)).includes('SOLO-A'), 'the finished session under New results', 60_000);
    // Open and leave at once.
    await t.page.locator('a[href^="/app/session/"]').filter({ hasText: 'SOLO-A' }).first().click();
    await t.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await sleep(1000);
    await t.page.goBack();
    await sleep(3500);
    expect((await g(/^New results/)).includes('SOLO-A')).toBe(true);
    // Open and stay: the end of the conversation on screen for five seconds clears it.
    await t.page.locator('a[href^="/app/session/"]').filter({ hasText: 'SOLO-A' }).first().click();
    await t.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await t.page.locator('ol[aria-label="Conversation, oldest first"]').waitFor({ timeout: 60_000 });
    await until(
      async () => {
        await t.page.getByRole('button', { name: 'More actions' }).click();
        const dialog = t.page.getByRole('dialog');
        await dialog.waitFor({ timeout: 10_000 });
        const readNow = (await dialog.innerText()).includes('Mark unread');
        await dialog.getByRole('button', { name: 'Close' }).click();
        await sleep(400);
        return readNow;
      },
      'the page to show it was read',
      30_000,
    );
    await t.page.goto(`${WEB}/app`);
    await until(async () => (await g(/^Idle/)).includes('SOLO-A'), 'the session under Idle', 30_000);
    expect((await g(/^New results/)).includes('SOLO-A')).toBe(false);
    // The PC clears its own record: a restart still shows it read.
    await sleep(2500);
    await t.stopCompanion();
    await t.startCompanion();
    await sleep(5000);
    await t.page.goto(`${WEB}/app`);
    await sleep(2500);
    expect((await g(/^New results/)).includes('SOLO-A')).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(t.amberlightDir), 'marks'))).toBe(false);
    // Mark unread brings it back, and it survives a restart too.
    await t.page.locator('a[href^="/app/session/"]').filter({ hasText: 'SOLO-A' }).first().click();
    await t.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await t.page.getByRole('button', { name: 'More actions' }).click();
    await t.page.getByRole('dialog').getByRole('button', { name: /^Mark unread/ }).click();
    await t.page.goto(`${WEB}/app`);
    await until(async () => (await g(/^New results/)).includes('SOLO-A'), 'it to come back', 60_000);
    await sleep(2500);
    await t.stopCompanion();
    await t.startCompanion();
    await sleep(6000);
    await t.page.goto(`${WEB}/app`);
    await sleep(2500);
    expect((await g(/^New results/)).includes('SOLO-A')).toBe(true);
    expect(a.id.length).toBeGreaterThan(0);
  });

  it('a new prompt clears the unread of that session', async () => {
    const b = await finished('solo2', 'SOLO-B draft the made-up newsletter');
    await t.page.goto(`${WEB}/app`);
    await until(async () => (await g(/^New results/)).includes('SOLO-B'), 'the finished session under New results', 60_000);
    await hookCall(t.home, 'UserPromptSubmit', { ...b.common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: 'SOLO-B and now the second part' }).done;
    await until(async () => (await g(/^Working/)).includes('SOLO-B'), 'the session to be Working', 60_000);
    expect((await g(/^New results/)).includes('SOLO-B')).toBe(false);
  });
  it('when Amberlight also lists the session, reading to the end writes a marks request and leaves seen.txt alone', async () => {
    const c = await finished('both', 'BOTH-C review the made-up contract');
    const ts = Date.now() - 4000;
    fs.writeFileSync(path.join(t.amberlightDir, `${c.id}.json`), JSON.stringify({ session: c.id, project: 'both', projectDir: 'C:\\work\\both', entry: 'cli', pid: process.pid, state: 'done', detail: '', asks: false, question: '', task: 'BOTH-C review the made-up contract', since: ts, ts, event: 'Stop', ran: 75 }));
    await t.page.goto(`${WEB}/app`);
    await until(async () => (await g(/^New results/)).includes('BOTH-C'), 'the session under New results', 60_000);
    await t.page.locator('a[href^="/app/session/"]').filter({ hasText: 'BOTH-C' }).first().click();
    await t.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await t.page.locator('ol[aria-label="Conversation, oldest first"]').waitFor({ timeout: 60_000 });
    const marksDir = path.join(path.dirname(t.amberlightDir), 'marks');
    const sent = await until(() => (fs.existsSync(marksDir) && fs.readdirSync(marksDir).length ? fs.readdirSync(marksDir).map((f) => fs.readFileSync(path.join(marksDir, f), 'utf8')) : undefined), 'a marks request after reading to the end', 60_000);
    expect(sent).toContain(`read ${c.id} ${ts}\n`);
    expect(fs.existsSync(path.join(path.dirname(t.amberlightDir), 'seen.txt'))).toBe(false);
  });
});
