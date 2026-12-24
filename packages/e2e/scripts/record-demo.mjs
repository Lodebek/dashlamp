// Records the demo playing by itself on each of the three screens, for the video: the clean views
// (app screen and pointer only), headless, with Playwright's recorder. No window is shown.
//
//   npm run build -w @dashlamp/web
//   node packages/e2e/scripts/record-demo.mjs
//
// Writes demo-phone.webm, demo-laptop.webm and demo-desktop.webm to notes/video/footage (beside the
// repository), then plays each file back to check its length and that its frames are not black.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const OUT = path.resolve(ROOT, '../notes/video/footage');
const WEB = 'http://localhost:3210';
const VIEWS = [
  { device: 'phone', size: { width: 1080, height: 1920 } },
  { device: 'laptop', size: { width: 1920, height: 1080 } },
  { device: 'desktop', size: { width: 2560, height: 1440 } },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const answers = () => fetch(`${WEB}/demo`).then((r) => r.ok, () => false);

async function record(browser, { device, size }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-footage-'));
  const context = await browser.newContext({ viewport: size, recordVideo: { dir: tmp, size } });
  const page = await context.newPage();
  await page.goto(`${WEB}/demo?play=1&device=${device}&clean=1`);
  await page.locator('body[data-demo-done="true"]').waitFor({ timeout: 150_000 });
  await sleep(1500);
  const video = page.video();
  await context.close();
  const file = path.join(OUT, `demo-${device}.webm`);
  await video.saveAs(file);
  fs.rmSync(tmp, { recursive: true, force: true });
  return file;
}

/** Plays the file in a page of its own: its length, its size, and how light five of its frames are
 * and how much is drawn in them (a blank frame has no spread of light and dark at all). */
async function check(browser, file, frames) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('http://footage.test/**', (route) =>
    route.request().url().endsWith('.webm')
      ? route.fulfill({ contentType: 'video/webm', body: fs.readFileSync(file) })
      : route.fulfill({ contentType: 'text/html', body: '<video muted preload="auto"></video>' }),
  );
  await page.goto('http://footage.test/');
  const result = await page.evaluate(async (keep) => {
    const v = document.querySelector('video');
    // Read whole into the page first: a served file cannot be sought in, a held one can.
    v.src = URL.createObjectURL(await (await fetch('/v.webm')).blob());
    const next = (event) => new Promise((done, fail) => ((v.addEventListener(event, done, { once: true }), v.addEventListener('error', fail, { once: true }))));
    if (v.readyState < 1) await next('loadedmetadata');
    if (!Number.isFinite(v.duration)) {
      v.currentTime = 1e9;
      await next('seeked');
    }
    const seconds = v.duration;
    const canvas = Object.assign(document.createElement('canvas'), { width: v.videoWidth, height: v.videoHeight });
    const g = canvas.getContext('2d');
    const light = [];
    const detail = [];
    const pictures = [];
    for (const at of [0.1, 0.3, 0.5, 0.7, 0.97]) {
      v.currentTime = seconds * at;
      await next('seeked');
      g.drawImage(v, 0, 0);
      const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
      let sum = 0;
      let squares = 0;
      let count = 0;
      for (let i = 0; i < px.length; i += 4 * 101) {
        const value = (px[i] + px[i + 1] + px[i + 2]) / 3;
        sum += value;
        squares += value * value;
        count++;
      }
      light.push(Math.round(sum / count));
      detail.push(Math.round(Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2))));
      if (keep) pictures.push(canvas.toDataURL('image/png').split(',')[1]);
    }
    return { seconds: Math.round(seconds * 10) / 10, width: v.videoWidth, height: v.videoHeight, light, detail, pictures };
  }, !!frames);
  await context.close();
  if (frames) result.pictures.forEach((p, i) => fs.writeFileSync(path.join(frames, `${path.basename(file, '.webm')}-${i + 1}.png`), Buffer.from(p, 'base64')));
  delete result.pictures;
  return result;
}

if (await answers()) throw new Error('Port 3210 is in use. Stop what is on it first.');
const web = spawn(process.execPath, [path.join(ROOT, 'node_modules/next/dist/bin/next'), 'start', '--port', '3210'], {
  cwd: path.join(ROOT, 'apps/web'),
  windowsHide: true,
  stdio: 'ignore',
});
let browser;
try {
  for (let i = 0; !(await answers()); i++) {
    if (i > 120) throw new Error('The built web app did not start (run `npm run build -w @dashlamp/web` first).');
    await sleep(500);
  }
  fs.mkdirSync(OUT, { recursive: true });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  // Set DASHLAMP_FRAMES to a folder to keep the frames that were checked.
  const frames = process.env.DASHLAMP_FRAMES;
  for (const view of VIEWS) {
    const file = await record(browser, view);
    const made = await check(browser, file, frames);
    const bytes = fs.statSync(file).size;
    console.log(`${view.device}: ${file}`);
    console.log(`  ${made.width}x${made.height}, ${made.seconds} s, ${(bytes / 1e6).toFixed(1)} MB, frame lightness ${made.light.join(' ')} of 255, spread ${made.detail.join(' ')}`);
    // The file viewer is black around the page, so one dark frame is normal.
    if (!(made.seconds > 5) || made.light.filter((l) => l < 25).length > 1 || made.detail.filter((d) => d > 8).length < 4 || made.width !== view.size.width || made.height !== view.size.height) process.exitCode = 1;
  }
} finally {
  await browser?.close().catch(() => {});
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(web.pid), '/T', '/F'], { stdio: 'ignore' });
  else web.kill('SIGKILL');
}
