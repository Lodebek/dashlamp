// Builds the `dashlamp` package that goes on npm: one bundled command-line file, the two hook
// scripts beside it, and nothing to install. Output: packages/companion/pack/dashlamp/.
//
//   node packages/companion/pack.mjs            build the folder
//   node packages/companion/pack.mjs --tarball  also write dashlamp-<version>.tgz next to it
//
// The workspace packages must be built first (npm run build), because the bundle is made from
// their compiled output.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const out = path.join(here, 'pack', 'dashlamp');
const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));

fs.rmSync(path.join(here, 'pack'), { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'hooks'), { recursive: true });

await build({
  entryPoints: [path.join(here, 'dist', 'cli.js')],
  outfile: path.join(out, 'cli.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'none',
  define: { __DASHLAMP_PACKAGED__: 'true' },
  logLevel: 'warning',
});
const cli = fs.readFileSync(path.join(out, 'cli.mjs'), 'utf8');
if (!cli.startsWith('#!/usr/bin/env node')) fs.writeFileSync(path.join(out, 'cli.mjs'), `#!/usr/bin/env node\n${cli}`);

fs.copyFileSync(path.join(root, 'packages/adapter-claude-code/hook.mjs'), path.join(out, 'hooks/claude-code.mjs'));
fs.copyFileSync(path.join(root, 'packages/adapter-antigravity/hook.mjs'), path.join(out, 'hooks/antigravity.mjs'));
fs.copyFileSync(path.join(root, 'packages/adapter-antigravity/sidecar.mjs'), path.join(out, 'hooks/antigravity-sidecar.mjs'));
fs.mkdirSync(path.join(out, 'hooks/listener'), { recursive: true });
for (const f of ['Listener.cs', 'listener.sh', 'listener.mjs', 'StartSession.cs']) fs.copyFileSync(path.join(root, 'packages/adapter-claude-code/listener', f), path.join(out, 'hooks/listener', f));
// The npm page gets its own short README, written for someone installing the program.
fs.copyFileSync(path.join(here, 'README.npm.md'), path.join(out, 'README.md'));
const licence = [path.join(here, 'LICENSE'), path.join(root, 'LICENSE')].find((p) => fs.existsSync(p));
if (licence) fs.copyFileSync(licence, path.join(out, 'LICENSE'));

fs.writeFileSync(
  path.join(out, 'package.json'),
  JSON.stringify(
    {
      name: 'dashlamp',
      version: pkg.version,
      description: 'Answer your desk AI coding sessions from your phone. This is the program for the PC: it checks each signed reply and hands it to the waiting session.',
      license: 'MIT',
      type: 'module',
      engines: { node: '>=22' },
      bin: { dashlamp: 'cli.mjs' },
      files: ['cli.mjs', 'hooks', 'README.md', 'LICENSE'],
      keywords: ['claude-code', 'ai-agents', 'hooks', 'remote-approval'],
    },
    null,
    2,
  ) + '\n',
);

if (process.argv.includes('--tarball')) {
  const r = spawnSync('npm', ['pack', '--pack-destination', path.join(here, 'pack')], { cwd: out, encoding: 'utf8', shell: true });
  if (r.status !== 0) {
    process.stderr.write(`${r.stdout}${r.stderr}`);
    process.exit(1);
  }
}
const size = (f) => `${(fs.statSync(path.join(out, f)).size / 1024).toFixed(0)} KB`;
console.log(`dashlamp ${pkg.version} -> ${out}  (cli.mjs ${size('cli.mjs')})`);
