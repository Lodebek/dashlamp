// Saves pictures of the app on a phone-sized screen. Needs `npm run build` done and Chrome installed.
// No model calls: the sessions are stand-ins calling the real hook.
//   npm run gallery -w @dashlamp/e2e                 pictures go to ./gallery
//   DASHLAMP_GALLERY_DIR=<folder> npm run gallery -w @dashlamp/e2e
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const r = spawnSync(process.execPath, [vitest, 'run', 'test/gallery.test.ts', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, DASHLAMP_GALLERY: '1' },
});
process.exit(r.status ?? 1);
