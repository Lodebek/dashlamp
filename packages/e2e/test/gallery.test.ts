/**
 * Pictures of the app on a phone-sized screen, for looking at rather than asserting on.
 *
 * Starts the same private stack as the scenarios, fills the queue with stand-in sessions that are
 * waiting in every way a session can wait (a short question, a long one, a long "finished, what
 * next", a file to approve, a command to approve), and saves what a phone shows for each.
 *
 *   npm run gallery -w @dashlamp/e2e          writes PNGs to DASHLAMP_GALLERY_DIR (default: ./gallery)
 *
 *   DASHLAMP_GALLERY_ENGINE=webkit ...        the same pictures in Safari's engine at iPhone size
 *
 * Each session gets two pictures: `-top` is what the phone shows when the page opens, before any
 * scrolling, and `-full` is the whole page. The first is the one that matters for "how much of the
 * screen is the actual content".
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { devices, webkit, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';
import { askingSession, hookCall, type HookCall } from '../src/standin.js';
import { openSession, startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_GALLERY === '1';
const OUT = path.resolve(process.env.DASHLAMP_GALLERY_DIR ?? 'gallery');
/** Safari's engine with an iPhone's screen, touch and user agent; otherwise Chrome at Android size. */
const IPHONE = process.env.DASHLAMP_GALLERY_ENGINE === 'webkit';
/** A current Android phone in Chrome with the address bar showing, or an iPhone 15 in Safari. */
const PHONE = IPHONE ? devices['iPhone 15']!.viewport : { width: 412, height: 780 };

const LONG_ANSWER = `I've finished the refactor of the billing module. Here is what changed and what I need from you.

## What I did

1. Split \`invoice.ts\` (1,140 lines) into \`invoice/model.ts\`, \`invoice/totals.ts\` and \`invoice/render.ts\`.
2. Replaced the hand-rolled rounding with the shared \`money.round()\` helper, which fixed two tests that were passing by accident.
3. Moved tax lookups behind a \`TaxSource\` interface so the sandbox and live providers can be swapped in tests.

## What I found

The old code rounded each line and then summed, while the PDF renderer summed and then rounded. On invoices with more than about forty lines the two totals could differ by a cent. The new code rounds once, at the end, in both places:

\`\`\`ts
export function invoiceTotal(lines: Line[]): Money {
  const raw = lines.reduce((sum, l) => sum + l.quantity * l.unitPrice, 0);
  return money.round(raw + taxFor(raw));
}
\`\`\`

All 214 tests pass. The three snapshot tests for the PDF changed by exactly that one cent on the 60-line fixture.

## What I need from you

There are two ways to ship this and I don't want to pick for you:

- **Keep old invoices as they were.** Totals already sent to customers stay untouched; only new invoices use the new rounding. Safer, but the two code paths live side by side until the old invoices age out.
- **Recalculate everything.** One code path, but 31 historical invoices change by a cent and finance will want to know.

Which do you want? If you have no preference I'd keep old invoices as they were.`;

const FILE = Array.from({ length: 60 }, (_, i) => `export const SETTING_${String(i + 1).padStart(2, '0')} = ${JSON.stringify(`value ${i + 1}`)};`).join('\n');

interface Standin {
  id: string;
  calls: HookCall[];
}

async function session(home: string, name: string, prompt: string): Promise<{ id: string; common: Record<string, string> }> {
  const id = randomUUID();
  const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: `C:\\work\\${name}` };
  await hookCall(home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
  await hookCall(home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt }).done;
  return { id, common };
}

function permission(home: string, common: Record<string, string>, tool: string, input: object): HookCall {
  return hookCall(home, 'PermissionRequest', {
    ...common,
    permission_mode: 'default',
    hook_event_name: 'PermissionRequest',
    tool_name: tool,
    tool_use_id: `toolu_${randomUUID().slice(0, 8)}`,
    tool_input: input,
  });
}

let s: Stack;
/** The page the pictures are taken on: the stack's own Chrome page, or a paired WebKit page. */
let view: Page;
let wk: Browser | null = null;
const open: Standin[] = [];

describe.skipIf(!ON)('phone gallery', () => {
  beforeAll(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    s = await startStack();
    if (IPHONE) {
      // A second device: sign in, make its key, and trust it on the PC by its code.
      wk = await webkit.launch({ headless: true });
      view = await (await wk.newContext({ ...devices['iPhone 15']! })).newPage();
      await view.goto(`${WEB}/dev/sign-in?user=e2e&next=${encodeURIComponent(`${WEB}/app/devices`)}`);
      await view.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 90_000 });
      await view.getByRole('button', { name: 'Pair this device' }).first().click();
      await view.getByRole('button', { name: 'Create signing key' }).click();
      const code = await until(async () => (await view.locator('body').innerText()).match(/\b[0-9a-f]{4}(?:[ -][0-9a-f]{4}){4}\b/)?.[0], 'the iPhone-engine page to show its code', 30_000);
      const fp = code.replace(/ /g, '-');
      await until(() => (s.cli('sync'), s.cli('phones').includes(fp)), 'the PC to learn of the new key', 30_000);
      if (!/Trusted/.test(s.cli('trust', fp))) throw new Error('could not trust the iPhone-engine key');
      await view.screenshot({ path: path.join(OUT, '0-pairing-code.png') });
    } else {
      view = s.page;
      await view.setViewportSize(PHONE);
    }

    const a = await session(s.home, 'billing', 'GAL-STOP Refactor the billing module and tell me what you need');
    open.push({ id: a.id, calls: [hookCall(s.home, 'Stop', { ...a.common, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: LONG_ANSWER }, ['--mode', 'rewake'])] });

    // A session with a conversation file behind it, so the page has a conversation to show.
    {
      const id = randomUUID();
      const file = path.join(s.home, `${id}.jsonl`);
      const at = (m: number): string => new Date(Date.now() - (30 - m) * 60_000).toISOString();
      const you = (m: number, text: string): string => JSON.stringify({ type: 'user', turnOrigin: 'human', timestamp: at(m), message: { role: 'user', content: text } });
      const ai = (m: number, content: unknown[]): string => JSON.stringify({ type: 'assistant', timestamp: at(m), message: { role: 'assistant', content } });
      const lines = [
        you(0, 'GAL-CONV The export button on the invoices page does nothing. Find out why and fix it.'),
        ai(1, [{ type: 'text', text: 'I will look at the invoices page and the export handler.' }]),
        ai(1, [{ type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'exportInvoices' } }]),
        ai(2, [{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'C:\\work\\shop\\src\\pages\\invoices.tsx' } }]),
        ai(3, [{ type: 'text', text: 'Found it. The button calls `exportInvoices` but the handler was renamed to `exportInvoiceCsv` last week, so the click throws and nothing happens.\n\n```ts\n<button onClick={() => exportInvoiceCsv(selected)}>Export</button>\n```\n\nThere are two ways to fix it.' }]),
        ai(3, [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Rename the call, or keep the old name as an alias?', options: [{ label: 'Rename the call' }, { label: 'Keep an alias' }] }] } }]),
        JSON.stringify({ type: 'user', timestamp: at(9), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'Your questions have been answered: "Rename the call, or keep the old name as an alias?"="Rename the call". You can now continue with the user\'s answers in mind.' }] } }),
        ai(10, [{ type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: 'C:\\work\\shop\\src\\pages\\invoices.tsx', old_string: 'a', new_string: 'b' } }]),
        ai(11, [{ type: 'tool_use', id: 't4', name: 'Bash', input: { command: 'npm test', description: 'Run the invoice tests' } }]),
        ai(13, [{ type: 'text', text: 'Renamed the call and the 14 invoice tests pass.' }]),
        JSON.stringify({ type: 'user', timestamp: at(20), message: { role: 'user', content: '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "Stop": Reply from Pixel phone (signed on the user\'s paired device and verified on this computer):\nGood. Does the PDF export have the same problem?\n</system-reminder>' } }),
        ai(21, [{ type: 'tool_use', id: 't5', name: 'Grep', input: { pattern: 'exportPdf' } }]),
        ai(22, [{ type: 'text', text: 'No. The PDF export uses its own handler, `exportInvoicePdf`, and that name never changed. I clicked through it in the test page and it downloads a file.\n\nDo you want me to add a test that clicks both export buttons, so a rename like this fails the build next time?' }]),
      ];
      fs.writeFileSync(file, lines.join('\n') + '\n');
      const common = { session_id: id, transcript_path: file, cwd: 'C:\\work\\shop' };
      await hookCall(s.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
      await hookCall(s.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: 'GAL-CONV The export button on the invoices page does nothing' }).done;
      open.push({
        id,
        calls: [
          hookCall(
            s.home,
            'Stop',
            { ...common, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'No. The PDF export uses its own handler, `exportInvoicePdf`, and that name never changed. I clicked through it in the test page and it downloads a file.\n\nDo you want me to add a test that clicks both export buttons, so a rename like this fails the build next time?' },
            ['--mode', 'rewake'],
          ),
        ],
      });
    }

    const b = await session(s.home, 'colours', 'GAL-QSHORT Ask me which colour I prefer');
    open.push({
      id: b.id,
      calls: [
        permission(s.home, b.common, 'AskUserQuestion', {
          questions: [{ question: 'Which colour do you prefer?', header: 'Colour', options: [{ label: 'Red' }, { label: 'Blue' }], multiSelect: false }],
        }),
      ],
    });

    const c = await session(s.home, 'deploy', 'GAL-QLONG Plan the deploy and ask me what you need');
    open.push({
      id: c.id,
      calls: [
        permission(s.home, c.common, 'AskUserQuestion', {
          questions: [
            {
              question: 'The migration adds a NOT NULL column to a table with 4 million rows. How should I roll it out?',
              header: 'Rollout',
              multiSelect: false,
              options: [
                { label: 'Add nullable, backfill, then tighten', description: 'Three deploys, no downtime. The safe route for a table this size.' },
                { label: 'One migration with a default', description: 'One deploy. Locks the table for the rewrite; expect a pause of a few minutes.' },
                { label: 'New table and swap', description: 'Build a copy alongside, switch over in one transaction. Most work, cleanest result.' },
                { label: 'Hold off', description: 'Leave the schema alone for now and ship the code path behind a flag.' },
              ],
            },
            {
              question: 'Which environments should get it today?',
              header: 'Where',
              multiSelect: true,
              options: [
                { label: 'Preview', description: 'The shared test environment.' },
                { label: 'Staging', description: 'Mirrors production data from last night.' },
                { label: 'Production', description: 'Live customers.' },
              ],
            },
          ],
        }),
      ],
    });

    const d = await session(s.home, 'settings', 'GAL-WRITE Generate the settings file');
    open.push({ id: d.id, calls: [permission(s.home, d.common, 'Write', { file_path: 'C:\\work\\settings\\src\\generated\\settings.ts', content: FILE })] });

    const e = await session(s.home, 'cleanup', 'GAL-SHELL Clean the build output');
    open.push({
      id: e.id,
      calls: [permission(s.home, e.common, 'Bash', { command: 'rm -rf ./dist ./.cache && npm run build -- --mode production', description: 'Remove stale build output, then rebuild for production' })],
    });

    await sleep(4000);
  });

  afterAll(async () => {
    for (const o of open) o.calls.forEach((c) => c.kill());
    await wk?.close().catch(() => {});
    await s?.stop();
  });

  const shot = async (name: string): Promise<void> => {
    await view.waitForLoadState('networkidle').catch(() => {});
    await sleep(700);
    await view.evaluate(() => window.scrollTo(0, 0));
    await view.screenshot({ path: path.join(OUT, `${name}-top.png`) });
    await view.screenshot({ path: path.join(OUT, `${name}-full.png`), fullPage: true });
  };

  it('queue', async () => {
    await view.goto(`${WEB}/app`);
    await view.locator('a[href^="/app/session/"]').filter({ hasText: 'GAL-SHELL' }).first().waitFor({ timeout: 60_000 });
    await shot('1-queue');
    expect(fs.existsSync(path.join(OUT, '1-queue-top.png'))).toBe(true);
  });

  for (const [file, marker] of [
    ['2-finished-long', 'GAL-STOP'],
    ['3-question-short', 'GAL-QSHORT'],
    ['4-question-long', 'GAL-QLONG'],
    ['5-approve-file', 'GAL-WRITE'],
    ['6-approve-command', 'GAL-SHELL'],
  ] as const) {
    it(file, async () => {
      await view.goto(`${WEB}/app`);
      await openSession(view, marker);
      await view.locator('#answer-h').waitFor({ state: 'attached', timeout: 30_000 });
      await shot(file);
      // How much of the first screen the content gets: recorded next to the pictures.
      const m = await view.evaluate(() => {
        const vh = window.innerHeight;
        const header = document.querySelector('header')?.getBoundingClientRect().height ?? 0;
        const dock = document.querySelector('section[aria-labelledby="answer-h"]')?.getBoundingClientRect();
        const dockH = dock ? Math.max(0, vh - Math.max(0, dock.top)) : 0;
        return { vh, header: Math.round(header), dock: Math.round(dockH), content: Math.round(vh - header - dockH), page: document.documentElement.scrollHeight };
      });
      fs.appendFileSync(path.join(OUT, 'measurements.txt'), `${file}: screen ${m.vh}px, header ${m.header}px, answer dock ${m.dock}px, left for content ${m.content}px (${Math.round((m.content / m.vh) * 100)}%), whole page ${m.page}px\n`);
      expect(m.vh).toBe(PHONE.height);
    });
  }

  it('devices and setup', async () => {
    await view.goto(`${WEB}/app/devices`);
    await view.getByRole('heading', { name: 'Devices' }).first().waitFor({ timeout: 30_000 });
    await shot('7-devices');
    await view.goto(`${WEB}/app/settings`);
    await view.getByRole('heading', { name: 'Settings' }).first().waitFor({ timeout: 30_000 });
    await shot('7b-settings');
    await view.goto(`${WEB}/app/rules`);
    await view.getByRole('heading', { name: 'Rules' }).first().waitFor({ timeout: 30_000 });
    await shot('7c-rules');
    await view.goto(`${WEB}/app/setup`);
    await sleep(1500);
    await shot('8-setup');
  });

  it('a conversation', async () => {
    for (const scheme of ['light', 'dark'] as const) {
      await view.emulateMedia({ colorScheme: scheme });
      await view.goto(`${WEB}/app`);
      await openSession(view, 'GAL-CONV');
      await view.locator('ol[aria-label="Conversation, oldest first"]').waitFor({ timeout: 60_000 });
      await sleep(1200);
      await view.screenshot({ path: path.join(OUT, `10-conversation-${scheme}-as-opened.png`) });
      await view.screenshot({ path: path.join(OUT, `10-conversation-${scheme}-full.png`), fullPage: true });
    }
    await view.emulateMedia({ colorScheme: 'light' });
    expect(fs.existsSync(path.join(OUT, '10-conversation-dark-full.png'))).toBe(true);
  });

  // The sheet for adding a rule, as a phone shows it: empty, then with a rule typed, in both themes.
  it('rule sheet', async () => {
    for (const scheme of ['light', 'dark'] as const) {
      await view.emulateMedia({ colorScheme: scheme });
      await view.goto(`${WEB}/app/rules`);
      await view.getByRole('heading', { name: 'Rules' }).first().waitFor({ timeout: 30_000 });
      await view.getByRole('button', { name: /Add (your first )?rule/ }).first().click();
      await view.getByRole('dialog').waitFor({ timeout: 15_000 });
      await sleep(500);
      await view.screenshot({ path: path.join(OUT, `7d-rule-sheet-empty-${scheme}.png`) });
      await view.getByRole('dialog').locator('textarea').fill('Dispatch agents of appropriate intelligence for follow-up tasks and keep token use low.');
      await sleep(400);
      await view.screenshot({ path: path.join(OUT, `7e-rule-sheet-typed-${scheme}.png`) });
    }
    await view.emulateMedia({ colorScheme: 'light' });
    expect(fs.existsSync(path.join(OUT, '7e-rule-sheet-typed-dark.png'))).toBe(true);
  });

  it('the privacy page, as a phone shows it', async () => {
    await view.goto(`${WEB}/privacy`);
    await view.getByRole('heading', { name: /privacy/i }).first().waitFor({ timeout: 30_000 });
    await shot('9-privacy');
  });
});

/**
 * The Queue with the mix that went wrong on the real PC (made-up titles): sessions DashLamp hooks and
 * sessions only Amberlight sees, finished ones and one that lost its open question in a restart.
 * Every one must be listed, in the lists Amberlight's own labels give. Light and dark, 390 px wide.
 *
 *   DASHLAMP_GALLERY_DIR=<folder> npm run gallery -w @dashlamp/e2e -- -t "queue mix"
 */
describe.skipIf(!ON)('queue mix', () => {
  let m: Stack;
  beforeAll(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    m = await startStack();
    await m.page.setViewportSize({ width: 390, height: 844 });
    const hours = (h: number): number => Date.now() - h * 3600_000;
    const put = (name: string, body: object): void => fs.writeFileSync(path.join(m.amberlightDir, name), JSON.stringify(body));
    const claude = (id: string, over: object): object => ({ session: id, project: 'work', projectDir: 'C:\\work\\x', entry: 'cli', pid: process.pid, detail: '', asks: false, question: '', event: 'Stop', ...over });
    const seenLines: string[] = [];
    // Finished and looked at: Idle.
    ['Tidy the invoice export', 'Fix the login redirect', 'Write the tenant report', 'Rename the shipping tables', 'Update the packing list'].forEach((task, n) => {
      const id = randomUUID();
      const ts = hours(2 + n * 3);
      put(`${id}.json`, claude(id, { projectDir: `C:\\work\\p${n}`, project: `p${n}`, state: 'done', task, since: ts - 600_000, ts }));
      seenLines.push(`${id} ${ts}`);
    });
    ['Plan the Lisbon trip', 'Compare three standing desks', 'Draft a thank-you note'].forEach((task, n) => {
      put(`browser-4242-${n + 1}.json`, { session: `browser-4242-${n + 1}`, project: ['Claude', 'ChatGPT', 'Gemini'][n], projectDir: '', entry: 'browser', pid: process.pid, state: 'done', detail: '', task, since: hours(6 + n), ts: hours(6 + n), tab: n + 1, win: 1, browser: 'Chrome', tabTitle: task, seen: true });
    });
    // Finished, nobody has looked yet: New results. Stopped on a question: Needs you. Busy: Working.
    ['Summarise the survey answers', 'Check the backup schedule'].forEach((task, n) => {
      const id = randomUUID();
      put(`${id}.json`, claude(id, { projectDir: `C:\\work\\turn${n}`, project: `turn${n}`, state: 'done', task, since: hours(0.4 + n), ts: hours(0.3 + n) }));
    });
    {
      const id = randomUUID();
      put(`${id}.json`, claude(id, { projectDir: 'C:\\work\\garden', project: 'garden', state: 'done', asks: true, question: 'Should the new beds go along the north fence?', task: 'Lay out the garden beds', since: hours(1.5), ts: hours(1.4) }));
    }
    {
      const id = randomUUID();
      put(`${id}.json`, claude(id, { projectDir: 'C:\\work\\ledger', project: 'ledger', state: 'working', task: 'Reconcile the March ledger', since: hours(0.2), ts: Date.now() - 20_000 }));
    }
    fs.writeFileSync(path.join(path.dirname(m.amberlightDir), 'seen.txt'), seenLines.join('\r\n'));

    // Hooked by DashLamp: four sessions that ended, and one that asked a question before the PC program was restarted.
    for (const task of ['Archive the 2025 receipts', 'Migrate the old wiki pages', 'Rotate the staging keys', 'Clean up the photo folders']) {
      const id = randomUUID();
      const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: `C:\\work\\${task.split(' ')[0]!.toLowerCase()}` };
      await hookCall(m.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
      await hookCall(m.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: task }).done;
      await hookCall(m.home, 'SessionEnd', { ...common, hook_event_name: 'SessionEnd', reason: 'other' }).done;
    }
    const q = await askingSession(m.home, 'Pick the logo colour for the brochure', 'Which blue for the brochure?', ['Navy', 'Sky']);
    await sleep(3000);
    await m.stopCompanion();
    q.ask.kill();
    await m.startCompanion();
  });
  afterAll(async () => {
    await m?.stop();
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`queue mix ${scheme}`, async () => {
      await m.page.emulateMedia({ colorScheme: scheme });
      await m.page.goto(`${WEB}/app`);
      const rows = m.page.locator('a[href^="/app/session/"]');
      await until(async () => (await rows.count()) >= 16, 'all sixteen sessions to be listed', 90_000);
      await sleep(800);
      const body = (await m.page.locator('main').innerText()).replace(/\s+/g, ' ');
      const lower = body.toLowerCase();
      for (const heading of ['needs you', 'new results', 'working', 'idle', 'earlier']) expect(lower).toContain(heading);
      expect(lower).not.toContain('waiting at your desk');
      expect(body).toContain('Answer at your desk');
      // Rows are compact: how many fit on the first screen.
      const fit = await rows.evaluateAll((els) => els.filter((e) => { const r = (e.closest('li') ?? e).getBoundingClientRect(); return r.height > 0 && r.bottom <= window.innerHeight - 72 /* the tab bar */; }).length);
      console.log(`[queue mix ${scheme}] rows fully above the tab bar on the first screen: ${fit}`);
      await m.page.evaluate(() => window.scrollTo(0, 0));
      await m.page.screenshot({ path: path.join(OUT, `11-queue-${scheme}.png`) });
      await m.page.screenshot({ path: path.join(OUT, `11-queue-${scheme}-full.png`), fullPage: true });
      expect(fit).toBeGreaterThanOrEqual(8);
    });
  }
});

/**
 * The attention model as the notes show it: about fifteen made-up sessions in every state, full page, light and dark,
 * and the notification settings page.
 *
 *   DASHLAMP_GALLERY_DIR=<folder> npm run gallery -w @dashlamp/e2e -- -t "attention gallery"
 */
describe.skipIf(!ON)('attention gallery', () => {
  let m: Stack;
  beforeAll(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    m = await startStack();
    await m.page.setViewportSize({ width: 390, height: 844 });
    const hours = (h: number): number => Date.now() - Math.round(h * 3600_000);
    const put = (name: string, body: object): void => fs.writeFileSync(path.join(m.amberlightDir, name), JSON.stringify(body));
    const claude = (id: string, over: object): object => ({ session: id, project: 'work', projectDir: 'C:\\work\\x', entry: 'cli', pid: process.pid, detail: '', asks: false, question: '', event: 'Stop', ...over });
    const seenLines: string[] = [];
    ['Tidy the invoice export', 'Fix the login redirect', 'Write the tenant report', 'Rename the shipping tables'].forEach((task, n) => {
      const id = randomUUID();
      const ts = hours(20 + n * 11);
      put(`${id}.json`, claude(id, { projectDir: `C:\\work\\p${n}`, project: `p${n}`, state: 'done', task, since: ts - 600_000, ts, ran: 600 }));
      seenLines.push(`${id} ${ts}`);
    });
    ['Plan the Lisbon trip', 'Compare three standing desks'].forEach((task, n) => {
      put(`browser-4242-${n + 1}`, { session: `browser-4242-${n + 1}`, project: 'Claude', projectDir: '', entry: 'browser', pid: process.pid, state: 'done', detail: '', task, since: hours(40 + n), ts: hours(40 + n), tab: n + 1, win: 1, browser: 'Chrome', tabTitle: task, seen: true });
    });
    const lit = (task: string, h: number, over: object): void => {
      const id = randomUUID();
      const ts = hours(h);
      put(`${id}.json`, claude(id, { projectDir: `C:\\work\\${task.split(' ')[0]!.toLowerCase()}`, project: task.split(' ')[0]!.toLowerCase(), task, since: ts, ts, ...over }));
    };
    lit('Lay out the garden beds', 0.1, { state: 'done', asks: true, question: 'Should the new beds go along the north fence?' });
    lit('Choose the label printer', 1.2, { state: 'done', asks: true, question: 'Which of the two printers should I order?' });
    lit('Rebuild the search index', 2, { state: 'failed', ran: 410 });
    lit('Nightly benchmark results', 3, { state: 'done', ran: 32400 });
    lit('Summarise the survey answers', 0.5, { state: 'done', ran: 90 });
    lit('Check the backup schedule', 7, { state: 'done', ran: 2700 });
    lit('Reconcile the March ledger', 0.2, { state: 'working' });
    lit('Convert the photo archive', 0.4, { state: 'working' });
    fs.writeFileSync(path.join(path.dirname(m.amberlightDir), 'seen.txt'), seenLines.join('\r\n'));
    for (const task of ['Archive the 2025 receipts', 'Migrate the old wiki pages']) {
      const id = randomUUID();
      const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: `C:\\work\\${task.split(' ')[0]!.toLowerCase()}` };
      await hookCall(m.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
      await hookCall(m.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: task }).done;
      await hookCall(m.home, 'SessionEnd', { ...common, hook_event_name: 'SessionEnd', reason: 'other' }).done;
    }
  });
  afterAll(async () => {
    await m?.stop();
  });

  for (const scheme of ['light', 'dark'] as const) {
    it(`queue ${scheme}`, async () => {
      await m.page.emulateMedia({ colorScheme: scheme });
      await m.page.goto(`${WEB}/app`);
      await until(async () => (await m.page.locator('a[href^="/app/session/"]').count()) >= 14, 'every session to be listed', 90_000);
      await until(async () => /2 needs you/.test((await m.page.locator('#queue-summary').innerText().catch(() => '')) ?? ''), 'the summary line', 30_000);
      await sleep(800);
      const lower = (await m.page.locator('main').innerText()).toLowerCase();
      for (const heading of ['needs you', 'failed', 'new results', 'working', 'idle', 'earlier']) expect(lower).toContain(heading);
      await m.page.evaluate(() => window.scrollTo(0, 0));
      await m.page.screenshot({ path: path.join(OUT, `14-queue-${scheme}.png`), fullPage: true });
      expect(fs.existsSync(path.join(OUT, `14-queue-${scheme}.png`))).toBe(true);
    });
  }

  it('a session page and a row sheet, dark', async () => {
    await m.page.emulateMedia({ colorScheme: 'dark' });
    await m.page.goto(`${WEB}/app`);
    await until(async () => (await m.page.locator('a[href^="/app/session/"]').count()) >= 14, 'every session to be listed', 90_000);
    const row = m.page.locator('li', { has: m.page.locator('a[href^="/app/session/"]', { hasText: 'Nightly benchmark results' }) }).first();
    await row.getByRole('button', { name: 'More actions' }).click();
    const sheet = m.page.getByRole('dialog');
    await sheet.waitFor({ timeout: 15_000 });
    await sleep(800);
    await m.page.screenshot({ path: path.join(OUT, '16-row-sheet-dark.png') });
    await sheet.getByRole('button', { name: 'Close' }).click();
    await m.page.emulateMedia({ colorScheme: 'light' });
    expect(fs.existsSync(path.join(OUT, '16-row-sheet-dark.png'))).toBe(true);
  });

  it('notification settings', async () => {
    await m.page.emulateMedia({ colorScheme: 'light' });
    await m.page.goto(`${WEB}/app/settings`);
    await m.page.getByRole('heading', { name: 'Notifications' }).first().waitFor({ timeout: 30_000 });
    await sleep(1200);
    await m.page.getByRole('heading', { name: 'Notifications' }).first().scrollIntoViewIfNeeded();
    await m.page.screenshot({ path: path.join(OUT, '14-notify-settings.png'), fullPage: true });
    expect(fs.existsSync(path.join(OUT, '14-notify-settings.png'))).toBe(true);
  });
});

/**
 * The session page on the owner's phone (412 x 915, dark): a question only the PC can answer (one slim line under a
 * conversation that has the room), and one that can be answered here (the composer).
 *
 *   DASHLAMP_GALLERY_DIR=<folder> npm run gallery -w @dashlamp/e2e -- -t "session page shots"
 */
describe.skipIf(!ON)('session page shots', () => {
  let m: Stack;
  const open: HookCall[] = [];
  const transcript = (home: string, id: string, lines: string[]): string => {
    const file = path.join(home, `${id}.jsonl`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    return file;
  };
  beforeAll(async () => {
    fs.mkdirSync(OUT, { recursive: true });
    m = await startStack();
    await m.page.setViewportSize({ width: 412, height: 915 });
    const at = (min: number): string => new Date(Date.now() - (40 - min) * 60_000).toISOString();
    const you = (min: number, t: string): string => JSON.stringify({ type: 'user', turnOrigin: 'human', timestamp: at(min), message: { role: 'user', content: t } });
    const ai = (min: number, content: unknown[]): string => JSON.stringify({ type: 'assistant', timestamp: at(min), message: { role: 'assistant', content } });
    const id = randomUUID();
    const file = transcript(m.home, id, [
      you(0, 'SHOT-A Plan the made-up kitchen renovation and tell me what you need.'),
      ai(1, [{ type: 'text', text: 'I will start with the room measurements and the list of fixtures.' }]),
      ai(2, [{ type: 'tool_use', id: 'a1', name: 'Read', input: { file_path: 'C:\\work\\kitchen\\notes.md' } }]),
      ai(3, [{ type: 'tool_use', id: 'a2', name: 'Grep', input: { pattern: 'cabinet' } }]),
      ai(6, [{ type: 'text', text: 'The room is 3.4 m by 4.1 m. Eleven fixtures are listed, and four of them are over budget.' }]),
      you(9, 'Which four?'),
      ai(10, [{ type: 'text', text: 'The range hood, the two pendant lights and the tap. Together they are 620 over.' }]),
      ai(12, [{ type: 'text', text: 'The plan is ready. Shall I start with the order for the cabinets, or the electrics first?' }]),
    ]);
    const common = { session_id: id, transcript_path: file, cwd: 'C:\\work\\kitchen' };
    await hookCall(m.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
    await hookCall(m.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: 'SHOT-A Plan the made-up kitchen renovation' }).done;
    open.push(hookCall(m.home, 'Stop', { ...common, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'The plan is ready. Shall I start with the order for the cabinets, or the electrics first?' }, ['--mode', 'rewake']));
    const deskId = randomUUID();
    const ts = Date.now() - 3600_000;
    fs.writeFileSync(path.join(m.amberlightDir, `${deskId}.json`), JSON.stringify({ session: deskId, project: 'garden', projectDir: 'C:\\work\\garden', entry: 'cli', pid: process.pid, state: 'done', detail: '', asks: true, question: 'Should the new beds go along the north fence?', task: 'SHOT-B Lay out the garden beds', since: ts, ts, event: 'Stop' }));
    await m.page.emulateMedia({ colorScheme: 'dark' });
    await m.page.goto(`${WEB}/app`);
    await until(async () => (await m.page.locator('a[href^="/app/session/"]').count()) >= 2, 'both sessions to be listed', 90_000);
  });
  afterAll(async () => {
    open.forEach((c) => c.kill());
    await m?.stop();
  });

  it('a question only the PC can answer, and one that can be answered here', async () => {
    await m.page.goto(`${WEB}/app`);
    await m.page.locator('a[href^="/app/session/"]').filter({ hasText: 'SHOT-B' }).first().click();
    await m.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await m.page.getByText('Not connected yet').waitFor({ timeout: 60_000 });
    await sleep(1500);
    await m.page.screenshot({ path: path.join(OUT, '16-session-dark.png') });
    await m.page.goto(`${WEB}/app`);
    await m.page.locator('a[href^="/app/session/"]').filter({ hasText: 'SHOT-A' }).first().click();
    await m.page.waitForURL(/\/app\/session\//, { timeout: 30_000 });
    await m.page.getByRole('textbox').first().waitFor({ timeout: 60_000 });
    await m.page.locator('ol[aria-label="Conversation, oldest first"]').waitFor({ timeout: 60_000 });
    await sleep(1500);
    await m.page.screenshot({ path: path.join(OUT, '16-session-answerable-dark.png') });
    expect(fs.existsSync(path.join(OUT, '16-session-answerable-dark.png'))).toBe(true);
  });
});
