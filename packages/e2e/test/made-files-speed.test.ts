/**
 * How long a person waits for a picture after tapping it, at the timings the real program ships
 * with (nothing is shortened: the companion is started exactly as `dashlamp start` starts it, and
 * the session page has been open for a while, as it has when someone reads and then taps).
 *
 * Fails if a small picture takes more than 5 seconds from tap to shown. Each run prints its legs:
 * times only, never a name or a word of what is in the file. No AI turns.
 *
 * Runs only through `npm run e2e -w @dashlamp/e2e -- test/made-files-speed.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until } from '../src/claude.js';
import { hookCall } from '../src/standin.js';
import { openSession, startStack, type Stack } from '../src/stack.js';

const ON = process.env.DASHLAMP_E2E === '1';
const TRIALS = Number(process.env.DASHLAMP_SPEED_TRIALS ?? 3);
const LIMIT_MS = 5000;

let s: Stack;

/** A plain picture, 320 by 200, made up here. */
function picture(): Buffer {
  const [w, h] = [320, 200];
  const raw = Buffer.alloc((w * 3 + 1) * h, 120);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A session whose one turn made one picture. */
async function makeSession(n: number): Promise<string> {
  const marker = `FILE-Q${n}`;
  const dir = s.project(`fast${n}`);
  const transcript = path.join(dir, 'speed.jsonl');
  const line = (o: unknown): string => JSON.stringify(o);
  fs.writeFileSync(
    transcript,
    [
      line({ type: 'user', timestamp: '2026-12-20T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text: `${marker} draw a picture` }] } }),
      line({ type: 'assistant', timestamp: '2026-12-20T10:00:05Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }),
    ].join('\n') + '\n',
  );
  const common = { session_id: randomUUID(), transcript_path: transcript, cwd: dir };
  await hookCall(s.home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
  await hookCall(s.home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: `${marker} draw a picture` }).done;
  await sleep(50);
  fs.writeFileSync(path.join(dir, `speed-${n}.png`), picture());
  await hookCall(s.home, 'Stop', { ...common, hook_event_name: 'Stop', stop_hook_active: false }).done;
  return marker;
}

/** When the PC's log says each thing happened, in epoch milliseconds. Event names only. */
function pcLog(event: string): number[] {
  const file = path.join(s.home, 'companion.log');
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((l) => {
      try {
        const e = JSON.parse(l) as { at: string; event: string };
        return e.event === event ? [Date.parse(e.at)] : [];
      } catch {
        return [];
      }
    });
}

describe.skipIf(!ON)('opening a made picture is fast at the real timings', () => {
  beforeAll(async () => {
    s = await startStack();
  });
  afterAll(async () => {
    await s?.stop();
  });

  it(`a small picture is shown within ${LIMIT_MS / 1000} seconds of the tap`, async () => {
    const took: number[] = [];
    for (let i = 1; i <= TRIALS; i++) {
      const marker = await makeSession(i);
      await openSession(s.page, marker);
      // This times the tap: previews, which would fetch the picture beforehand, are off.
      await s.page.evaluate(() => localStorage.setItem('dashlamp-preview-files', 'off'));
      await s.page.reload();
      const tile = s.page.locator('[data-made-files] button').filter({ hasText: `speed-${i}.png` });
      await tile.waitFor({ timeout: 90_000 });
      // Someone has been reading the page for a while before the tap.
      await sleep(12_000 + i * 700);
      const at = { asked: 0, down: 0 };
      const onRequest = (r: { method(): string; url(): string }) => {
        if (r.method() === 'POST' && /\/files\/[^/]+$/.test(new URL(r.url()).pathname) && !at.asked) at.asked = Date.now();
      };
      const onResponse = (r: { url(): string }) => {
        if (/\/chunks\/\d+$/.test(new URL(r.url()).pathname)) at.down = Date.now();
      };
      s.page.on('request', onRequest);
      s.page.on('response', onResponse);
      const tap = Date.now();
      await tile.click();
      const img = s.page.locator('[data-file-viewer] img');
      await until(async () => img.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth === 320, undefined, { timeout: 200 }).catch(() => false), 'the picture to be shown', 60_000);
      const shown = Date.now();
      s.page.off('request', onRequest);
      s.page.off('response', onResponse);
      const sent = pcLog('file_sent').find((t) => t >= tap - 50) ?? 0;
      // The PC notices with the sync that brought the request: the last one before it sent the file.
      const noticed = pcLog('synced').filter((t) => t >= tap - 50 && t <= sent).at(-1) ?? 0;
      const rel = (t: number) => (t ? `${((t - tap) / 1000).toFixed(2)}s` : 'never');
      const text = `[timeline file ${i}] asked ${rel(at.asked)} | PC noticed ${rel(noticed)} | PC sealed and uploaded ${rel(sent)} | device downloaded ${rel(at.down)} | shown ${rel(shown)}\n`;
      process.stderr.write(text);
      if (process.env.DASHLAMP_TIMELINE_FILE) fs.appendFileSync(process.env.DASHLAMP_TIMELINE_FILE, text);
      took.push(shown - tap);
      await s.page.getByRole('button', { name: 'Close' }).click();
    }
    for (const ms of took) expect(ms).toBeLessThan(LIMIT_MS);
  }, 90_000 * TRIALS);
});
