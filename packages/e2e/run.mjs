// Runs the end-to-end scenarios. Needs: `npm run build` done, Claude Code installed and signed in,
// Google Chrome installed, ports 3210 and 3211 free. Spends a few dozen small model calls.
//   npm run e2e -w @dashlamp/e2e            all scenarios
//   npm run e2e -w @dashlamp/e2e -- -t deny only those whose name matches
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const r = spawnSync(process.execPath, [vitest, 'run', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, DASHLAMP_E2E: '1' },
});
process.exit(r.status ?? 1);
