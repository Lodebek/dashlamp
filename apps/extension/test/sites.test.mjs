// Each site adapter with the watching script, on a hand-written copy of that site's chat page in
// headless Chrome or Edge. No request leaves this computer: every address is answered here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { EXT_ROOT, SRC } from '../scripts/files.mjs';
import { SITES } from '../src/sites/index.js';

let browser;
before(async () => {
  for (const channel of ['chrome', 'msedge']) {
    browser = await chromium.launch({ channel, headless: true }).catch(() => undefined);
    if (browser) return;
  }
  if (process.env.CI) throw new Error('neither Chrome nor Edge could be started');
});
after(() => browser?.close());

test('the sites of this version', () => {
  assert.deepEqual(SITES.map((s) => s.name), ['Claude', 'ChatGPT', 'Gemini', 'Grok', 'Meta AI']);
});

/** The page with a recording stand-in for chrome.runtime, then the two files the browser would run. */
async function open(site) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const body = readFileSync(join(EXT_ROOT, 'test', 'fixtures', `${site.id}.html`), 'utf8');
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body }));
  await page.goto(`https://${site.hosts[0]}/c/1`);
  await page.evaluate(() => {
    window.__reports = [];
    window.__ask = [];
    window.chrome = {
      runtime: {
        id: 'test',
        sendMessage: async (m) => void window.__reports.push(m),
        onMessage: { addListener: (f) => window.__ask.push(f), removeListener: (f) => (window.__ask = window.__ask.filter((x) => x !== f)) },
      },
    };
  });
  for (const file of [`sites/${site.id}.js`, 'chat/watch.js']) await page.addScriptTag({ content: readFileSync(join(SRC, ...file.split('/')), 'utf8') });
  const last = () => page.evaluate(() => window.__reports.at(-1));
  const until = async (busy) => {
    await page.waitForFunction((b) => window.__reports.at(-1)?.busy === b, busy, { timeout: 8000 });
    return last();
  };
  return { page, context, last, until };
}

for (const site of SITES) {
  test(`${site.name}: idle, then writing, then done, with the chat's own title`, async (t) => {
    if (!browser) return t.skip('neither Chrome nor Edge is installed');
    const { page, context, until } = await open(site);
    const idle = await until(false);
    assert.equal(idle.site, site.id);
    assert.equal(idle.title, 'Paper boat folding');
    await page.evaluate(() => document.querySelector('#composer').append(document.querySelector('#stop').content.cloneNode(true)));
    await until(true);
    await page.evaluate(() => document.querySelector('#composer').lastElementChild.remove());
    const done = await until(false);
    assert.doesNotMatch(JSON.stringify(done), /invented answer/i, 'nothing of the page but the title is reported');
    assert.deepEqual(Object.keys(done).sort(), ['busy', 'focused', 'site', 'title', 'type']);
    await context.close();
  });
}

test('a bare site name is sent as it is, and a second injection replaces the first', async (t) => {
  if (!browser) return t.skip('neither Chrome nor Edge is installed');
  const { page, context } = await open(SITES[0]);
  await page.evaluate(() => (document.title = 'Claude'));
  await page.waitForFunction(() => window.__reports.at(-1)?.title === 'Claude');
  await page.addScriptTag({ content: readFileSync(join(SRC, 'chat', 'watch.js'), 'utf8') });
  assert.equal(await page.evaluate(() => window.__ask.length), 1);
  await context.close();
});
