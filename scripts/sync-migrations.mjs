/**
 * Copies the schema from packages/server/migrations (where the API that owns it keeps it) to
 * migrations/ at the repository root, which is where the hosting platform reads it in a monorepo
 * deploy (`aws amplifygen3 deploy --filter apps/web`, run from the root). A folder beside
 * apps/web/amplify.jsonc, or one named by backend.migrationsDir, was not picked up (tried
 * December 19, 2026: three deploys applied nothing until the files were at the root).
 *
 * Run it after adding a migration:  npm run sync:migrations
 * It only ever adds files. A copy that differs from its source, or has no source, stops the run:
 * an applied migration must never change, so that is a mistake to look at, not to overwrite.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const from = join(root, 'packages', 'server', 'migrations');
const to = join(root, 'migrations');
const sql = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.sql')).sort() : []);

mkdirSync(to, { recursive: true });
const sources = sql(from);
const problems = [];
for (const name of sql(to)) {
  if (!sources.includes(name)) problems.push(`${name}: in migrations/ but not in packages/server/migrations`);
}
let copied = 0;
for (const name of sources) {
  const target = join(to, name);
  if (!existsSync(target)) {
    copyFileSync(join(from, name), target);
    copied += 1;
  } else if (!readFileSync(join(from, name)).equals(readFileSync(target))) {
    problems.push(`${name}: the two copies differ`);
  }
}
if (problems.length > 0) {
  console.error(`Migrations are out of step:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(copied === 0 ? `Migrations already in step (${sources.length} files).` : `Copied ${copied} of ${sources.length} migrations.`);
