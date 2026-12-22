// A copy of the extension for local tests: the same files, with one change to the manifest.
// "http://localhost/*" is added to optional_host_permissions so a local DashLamp (the web app on
// http://localhost:3210, or the test rig's proxy in front of it) can be connected. It is still an
// optional permission: the extension asks for it exactly as it asks for a hosted site.
// The store package (store/build-zip.mjs) never contains localhost.
//
//   node scripts/dev-build.mjs [outDir]     default: dist/dev
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXT_ROOT, SRC } from './files.mjs';

export const DEV_ORIGIN_PATTERN = 'http://localhost/*';

/** Writes the dev build and returns its folder. */
export function buildDev(outDir = join(EXT_ROOT, 'dist', 'dev')) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(SRC, outDir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));
  manifest.name = `${manifest.name} (dev)`;
  manifest.optional_host_permissions = [...(manifest.optional_host_permissions ?? []), DEV_ORIGIN_PATTERN];
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = buildDev(process.argv[2] ? resolve(process.argv[2]) : undefined);
  console.log(`dev build: ${dir}`);
}
