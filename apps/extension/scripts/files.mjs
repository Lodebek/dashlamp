// The extension's files: everything under src/, which is exactly what the store package holds.
import { readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SRC = join(EXT_ROOT, 'src');

/** Paths relative to src/, with forward slashes, sorted. Dotfiles are skipped. */
export function packageFiles(dir = SRC) {
  /** @type {string[]} */
  const out = [];
  const walk = (/** @type {string} */ d) => {
    for (const name of readdirSync(d)) {
      if (name.startsWith('.')) continue;
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(relative(dir, full).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}
