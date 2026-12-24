// A copy of the extension for local tests: the same files, with one change to the manifest.
// "http://localhost/*" is added to optional_host_permissions so a local DashLamp (the web app on
// http://localhost:3210, or the test rig's proxy in front of it) can be connected. It is still an
// optional permission: the extension asks for it exactly as it asks for a hosted site.
// The store package (store/build-zip.mjs) never contains localhost.
// With { standin: true } it also knows one more chat site, "Stand-in chat" on http://127.0.0.1, a
// page the end-to-end test serves itself, so Chat tabs is tested without contacting any real site.
//
//   node scripts/dev-build.mjs [outDir]     default: dist/dev
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXT_ROOT, SRC } from './files.mjs';

export const DEV_ORIGIN_PATTERN = 'http://localhost/*';
export const STANDIN_PATTERN = 'http://127.0.0.1/*';

/** Writes the dev build and returns its folder. */
export function buildDev(outDir = join(EXT_ROOT, 'dist', 'dev'), { standin = false } = {}) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(SRC, outDir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));
  manifest.name = `${manifest.name} (dev)`;
  manifest.optional_host_permissions = [...(manifest.optional_host_permissions ?? []), DEV_ORIGIN_PATTERN];
  if (standin) {
    const site = { id: 'standin', name: 'Stand-in chat', hosts: ['127.0.0.1'], matches: [STANDIN_PATTERN], brand: 'Stand-in', stop: '' };
    writeFileSync(join(outDir, 'sites', 'standin.js'), `(globalThis.DASHLAMP_SITES ||= {}).standin = ${JSON.stringify(site)};\n`);
    const index = join(outDir, 'sites', 'index.js');
    writeFileSync(index, readFileSync(index, 'utf8').replace("import './meta-ai.js';", "import './meta-ai.js';\nimport './standin.js';"));
    manifest.optional_host_permissions.push(STANDIN_PATTERN);
  }
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = buildDev(process.argv[2] ? resolve(process.argv[2]) : undefined);
  console.log(`dev build: ${dir}`);
}
