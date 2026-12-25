/**
 * Where this program's own files are, and where they live once installed.
 *
 * Two layouts:
 *
 * - From the repository: the command-line entry and the two hook scripts sit in their workspace
 *   packages. Nothing is copied; settings point at the repository.
 * - Packaged (the `dashlamp` package on npm, built by pack.mjs): one bundled `cli.mjs` with
 *   `hooks/` beside it. `npx dashlamp setup` runs that from npm's cache, which npm may clear at
 *   any time, so anything that is written down for later (the hook entries in an editor's
 *   settings, the start-at-sign-in command, the background process) must not point there.
 *   `settle()` copies the files into `<state folder>/app` and every such path points at the copy.
 *
 * The copy is plain files owned by the person, the same trust as the state folder beside it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hookScriptPath as repoClaudeHook } from '@dashlamp/adapter-claude-code/install';
import { hookScriptPath as repoAntigravityHook, sidecarScriptPath as repoAntigravitySidecar } from '@dashlamp/adapter-antigravity/install';

/** Replaced with `true` by the bundler when the npm package is built. */
declare const __DASHLAMP_PACKAGED__: boolean | undefined;
export const PACKAGED: boolean = typeof __DASHLAMP_PACKAGED__ !== 'undefined' && __DASHLAMP_PACKAGED__ === true;

export interface ProgramFiles {
  /** The folder that holds them, or null in the repository layout (they are in several). */
  dir: string | null;
  cli: string;
  claudeHook: string;
  antigravityHook: string;
  antigravitySidecar: string;
  /** Where the listener sources are, or null in the repository layout (they sit beside the Claude hook). */
  listenerDir: string | null;
}

/** The files of a packaged copy, relative to its folder. */
export const PACKAGE_FILES = [
  'cli.mjs',
  'hooks/claude-code.mjs',
  'hooks/antigravity.mjs',
  'hooks/antigravity-sidecar.mjs',
  'hooks/listener/Listener.cs',
  'hooks/listener/listener.sh',
  'hooks/listener/listener.mjs',
  'hooks/listener/StartSession.cs',
  'package.json',
] as const;

function packagedAt(dir: string): ProgramFiles {
  return {
    dir,
    cli: path.join(dir, 'cli.mjs'),
    claudeHook: path.join(dir, 'hooks', 'claude-code.mjs'),
    antigravityHook: path.join(dir, 'hooks', 'antigravity.mjs'),
    antigravitySidecar: path.join(dir, 'hooks', 'antigravity-sidecar.mjs'),
    listenerDir: path.join(dir, 'hooks', 'listener'),
  };
}

/** The files this process was started from. */
export function runningFiles(): ProgramFiles {
  if (PACKAGED) return packagedAt(path.dirname(fileURLToPath(import.meta.url)));
  return { dir: null, cli: fileURLToPath(new URL('./cli.js', import.meta.url)), claudeHook: repoClaudeHook(), antigravityHook: repoAntigravityHook(), antigravitySidecar: repoAntigravitySidecar(), listenerDir: null };
}

let settled: ProgramFiles | null = null;

/** The files to write down for later: the installed copy once `settle()` has run, else the running ones. */
export function programFiles(): ProgramFiles {
  return settled ?? runningFiles();
}

export function installedDir(home: string): string {
  return path.join(home, 'app');
}

const same = (a: string, b: string): boolean => {
  const n = (p: string): string => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  return n(a) === n(b);
};

export interface Settled {
  files: ProgramFiles;
  /** True when a file of the installed copy was written or replaced by this call. */
  changed: boolean;
}

/**
 * Makes sure the installed copy under `home` matches the running program, and makes
 * `programFiles()` answer with it. In the repository layout it does nothing.
 *
 * Each file is written beside its target and renamed over it, so a hook that starts while this
 * runs sees a whole old file or a whole new one.
 */
export function settle(home: string, from: ProgramFiles = runningFiles()): Settled {
  if (from.dir === null) return { files: from, changed: false };
  const to = installedDir(home);
  if (same(from.dir, to)) {
    settled = from;
    return { files: from, changed: false };
  }
  let changed = false;
  for (const rel of PACKAGE_FILES) {
    const src = path.join(from.dir, rel);
    const dst = path.join(to, rel);
    const want = fs.readFileSync(src);
    let have: Buffer | null = null;
    try {
      have = fs.readFileSync(dst);
    } catch {
      /* not there yet */
    }
    if (have !== null && have.equals(want)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const tmp = `${dst}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, want);
    fs.renameSync(tmp, dst);
    changed = true;
  }
  settled = packagedAt(to);
  return { files: settled, changed };
}

/**
 * Without copying anything: if an installed copy exists under `home`, make `programFiles()`
 * answer with it. For commands that only report (is start at sign-in pointing at this installation?).
 */
export function adopt(home: string): void {
  if (!PACKAGED || settled !== null) return;
  const there = packagedAt(installedDir(home));
  if (fs.existsSync(there.cli)) settled = there;
}

/** For tests: forget a previous `settle()`. */
export function unsettle(): void {
  settled = null;
}
