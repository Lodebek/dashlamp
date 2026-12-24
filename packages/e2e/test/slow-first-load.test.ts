/**
 * The first load while the backend is slow to answer (the hosted database waking). The person must
 * see the page at once, be told what is happening, and then get the list.
 *
 * The person is signed in (the session cookie goes with the page request) and the notifications
 * worker controls the page. The delay is put on the browser's side of the wire: every data call is
 * held for 8 seconds, which is where the hosted app waits (the page itself is a static file).
 * Uses a stand-in session: no model calls.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/slow-first-load.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep } from '../src/claude.js';
import { hookCall } from '../src/standin.js';
import { startStack, WEB, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const DELAY_MS = 8000;
const MARKER = 'SLOW-Q1';

let s: Stack;

const row = () => s.page.locator('a[href^="/app/session/"]').filter({ hasText: MARKER }).first();
const slow = () =>
  s.page.route('**/api/v1/**', async (route) => {
    await sleep(DELAY_MS);
    await route.continue().catch(() => {}); // the page may have moved on
  });

describe.skipIf(!ON)('the first load while the backend is slow', () => {
  beforeAll(async () => {
    s = await startStack();
    const common = { session_id: randomUUID(), cwd: s.project('slow') };
    await hookCall(s.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
    await hookCall(s.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: `${MARKER} please say hello` }).done;
    // Wait for the session to reach the server, and have the development server compile the page.
    await s.page.goto(`${WEB}/app`);
    await row().waitFor({ timeout: 90_000 });
    // A tab of its own starts with no kept list.
    await s.page.evaluate(() => sessionStorage.clear());
    await s.page.goto('about:blank');
  });
  afterAll(async () => {
    await s?.stop();
  });

  it('signed in: shows the frame and heading at once, says it is waking, then shows the list', async () => {
    expect((await s.context.cookies(WEB)).length).toBeGreaterThan(0);
    await slow();
    try {
      const t0 = Date.now();
      await s.page.goto(`${WEB}/app`, { waitUntil: 'commit' });
      await s.page.getByRole('heading', { name: 'Queue', level: 1 }).waitFor({ timeout: 2000 });
      await s.page.getByRole('navigation', { name: 'Main' }).first().waitFor({ timeout: 2000 });
      expect(Date.now() - t0).toBeLessThan(2000);
      expect(await row().count()).toBe(0);
      // Styled, not a white sheet: the app's own light background, painted within the two seconds.
      await s.page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0, null, { timeout: 2000 });
      const first = await s.page.evaluate(() => ({
        background: getComputedStyle(document.documentElement).backgroundColor,
        paint: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? Infinity,
        worker: !!navigator.serviceWorker.controller,
      }));
      expect(first.background).not.toMatch(/rgb\(255, 255, 255\)|rgba\(0, 0, 0, 0\)/);
      expect(first.paint).toBeLessThan(2000);
      expect(first.worker).toBe(true);
      await s.page.getByText('Waking up your DashLamp…').waitFor({ timeout: 4000 });
      await s.page.getByText('Still waking up.').waitFor({ timeout: 6000 });
      expect(await s.page.getByText('Waking up your DashLamp…').isVisible()).toBe(false);
      await row().waitFor({ timeout: 30_000 });
      expect(await s.page.getByText('Still waking up.').count()).toBe(0);
    } finally {
      await s.page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  it('on a reload shows the last list at once, marked as such, until the fresh one arrives', async () => {
    await row().waitFor({ timeout: 30_000 });
    await slow();
    try {
      await s.page.reload({ waitUntil: 'commit' });
      await s.page.getByText(/Showing the last list from .+\. Updating…/).waitFor({ timeout: 4000 });
      await row().waitFor({ timeout: 2000 });
      await s.page.getByText(/Showing the last list from/).waitFor({ state: 'detached', timeout: 30_000 });
      expect(await row().count()).toBe(1);
      // The first test's delayed load was kept, and Settings says so.
      await s.page.unrouteAll({ behavior: 'ignoreErrors' });
      await s.page.goto(`${WEB}/app/settings`);
      await s.page.getByRole('heading', { name: 'Slow loads' }).waitFor({ timeout: 30_000 });
      await s.page.getByText(/: (reloaded )?page took .+ to appear\..*First data: /).first().waitFor({ timeout: 2000 });
    } finally {
      await s.page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });
});
