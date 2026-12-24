/**
 * Finding the files a session made during a turn, and reading one of them again when a device asks.
 *
 * Every file has to pass the same checks both times: it is really inside the session's folder (after
 * following every link), no part of its path is node_modules or starts with a dot, and its name is
 * not that of a settings, key or credential file. Only pictures and PDFs, told by their first bytes,
 * ever have their bytes read for sending; anything else is named with its size and no more.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import * as C from './core.js';
import { DROP_FOLDER } from '@dashlamp/core';
import { isPlainObject } from './fsutil.js';

/** A file the session made, as this PC remembers it. */
export interface MadeEntry extends C.MadeFile {
  /** Its real path on this PC. Never uploaded. */
  path: string;
}

export const MAX_DEPTH = 4;
/** A folder larger than this is not walked further (and the PC log says so). */
export const MAX_ENTRIES_LOOKED_AT = 20_000;
/** A file changed this long before the turn began still counts: file times and our clock are not exact. */
export const CLOCK_SLACK_MS = 1000;
/** A PDF larger than this is not searched for its page count. */
const MAX_PDF_SCAN_BYTES = C.MADE_MAX_FILE_BYTES;

const FORBIDDEN_NAMES = new Set([
  'claude.md',
  'claude.local.md',
  'agents.md',
  '.mcp.json',
  'mcp.json',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'authorized_keys',
  'known_hosts',
  'token.txt',
  'htpasswd',
]);
const FORBIDDEN_ENDINGS =
  /\.(env|pem|key|ppk|pfx|p12|p8|pk8|crt|cer|cert|csr|der|jks|keystore|kdbx|asc|gpg|pgp|ovpn|tfstate|tfvars|keytab|mobileprovision)$/;
/** Words that mark a credential file, as whole words of the name. */
const FORBIDDEN_WORDS = /(^|[\s._-])(credentials?|secrets|secret(?=\.)|passwords|password(?=\.)|passwd|api[_-]?keys?|private[_-]?key|service[_-]?account|client[_-]?secret|(access|auth|refresh|api|bearer)[_-]?tokens?)([\s._-]|$)/;

/** True for a file that is never listed and never sent, whatever is in it. */
export function isForbiddenName(name: string): boolean {
  // Windows ignores case, and trailing dots and spaces.
  const n = name.toLowerCase().replace(/[. ]+$/, '');
  if (n === '' || n.startsWith('.') || n.includes(':')) return true;
  return FORBIDDEN_NAMES.has(n) || FORBIDDEN_ENDINGS.test(n) || n.startsWith('.env') || FORBIDDEN_WORDS.test(n);
}

/** A folder or file name the search never goes into or lists. */
function isSkippedSegment(name: string): boolean {
  return name.startsWith('.') || name.toLowerCase() === 'node_modules';
}

/** `file` relative to `root` as segments, or null when it is not inside it. Both must be real paths. */
function inside(root: string, file: string): string[] | null {
  const rel = path.relative(root, file);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep);
}

/** The real path of `file` when it may be listed for the folder whose real path is `root`; else null. */
export async function allowedPath(root: string, file: string): Promise<string | null> {
  // The name it was reached by must pass too: a link called notes.png pointing at a key is still caught below.
  if (isForbiddenName(path.basename(file))) return null;
  let real: string;
  try {
    real = await fs.promises.realpath(file);
  } catch {
    return null;
  }
  const parts = inside(root, real);
  if (!parts || parts.length > MAX_DEPTH) return null;
  if (parts.some(isSkippedSegment) || isForbiddenName(parts[parts.length - 1]!)) return null;
  return real;
}

/**
 * True for a folder too broad to search: a drive root, the home folder, or anything above it. A
 * session started there would be credited with whatever any other program wrote during the turn.
 */
export function isBroadFolder(root: string, home: string = os.homedir()): boolean {
  if (path.dirname(root) === root) return true;
  // `root` is a real path, so home must be too: a home reached by a link or a short name is still home.
  let real = home;
  try {
    real = fs.realpathSync.native(home);
  } catch {
    /* no such folder: compare the path as given */
  }
  const rel = path.relative(root, real);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** The real path of a session's folder, or null when it is not a folder that can be looked at. */
export async function realFolder(folder: string): Promise<string | null> {
  if (!path.isAbsolute(folder) || folder.startsWith('\\\\')) return null;
  try {
    const real = await fs.promises.realpath(folder);
    return (await fs.promises.stat(real)).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

interface Head {
  type: C.MadeType | null;
  /** The file is a key or certificate whatever its name says. */
  key: boolean;
}

function readHead(bytes: Uint8Array): Head {
  const text = Buffer.from(bytes.subarray(0, 64)).toString('latin1');
  return { type: C.detectMadeType(bytes), key: /^\uFEFF?-----BEGIN |^\xEF\xBB\xBF-----BEGIN |^PuTTY-User-Key-File/.test(text) };
}

/** Pages of a PDF when its page objects are plainly written; undefined when that cannot be told cheaply. */
export function pdfPageCount(bytes: Uint8Array): number | undefined {
  const n = Buffer.from(bytes).toString('latin1').match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  return n > 0 && n <= 10_000 ? n : undefined;
}

export interface FoundFile {
  path: string;
  name: string;
  size: number;
  type: C.MadeType | null;
  pages?: number;
  changedMs: number;
}

async function describe(real: string, sinceMs: number): Promise<FoundFile | null> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    const st = await fs.promises.stat(real);
    if (!st.isFile()) return null;
    const changedMs = Math.max(st.mtimeMs, st.birthtimeMs);
    if (changedMs < sinceMs - CLOCK_SLACK_MS) return null;
    handle = await fs.promises.open(real, 'r');
    const buf = Buffer.alloc(64);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const head = readHead(buf.subarray(0, bytesRead));
    if (head.key) return null;
    const openable = head.type !== null && st.size <= C.MADE_MAX_FILE_BYTES;
    let pages: number | undefined;
    if (openable && head.type === 'pdf' && st.size <= MAX_PDF_SCAN_BYTES) {
      const all = Buffer.alloc(st.size);
      await handle.read(all, 0, st.size, 0);
      pages = pdfPageCount(all);
    }
    return { path: real, name: path.basename(real), size: st.size, type: openable ? head.type : null, ...(pages ? { pages } : {}), changedMs };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export interface FindInput {
  /** The session's folder (not yet resolved). */
  folder: string;
  /** When the turn began, milliseconds since the epoch. */
  sinceMs: number;
  /** Paths the turn's Write and Edit calls named. */
  written?: readonly string[];
  /** For tests. */
  home?: string;
}

export interface FindResult {
  files: FoundFile[];
  /** The folder is too broad to search, so only written paths were considered. */
  broad: boolean;
  /** The folder has more entries than are looked at. */
  truncated: boolean;
}

/** The files of the session's folder created or changed since the turn began, newest first. */
export async function findMadeFiles(input: FindInput): Promise<FindResult> {
  const root = await realFolder(input.folder);
  if (!root) return { files: [], broad: false, truncated: false };
  const broad = isBroadFolder(root, input.home);
  const found = new Map<string, FoundFile>();
  let looked = 0;
  let truncated = false;

  const consider = async (file: string): Promise<void> => {
    const real = await allowedPath(root, file);
    if (!real || found.has(real)) return;
    const d = await describe(real, input.sinceMs);
    if (d) found.set(real, d);
  };

  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++looked > MAX_ENTRIES_LOOKED_AT) {
        truncated = true;
        return;
      }
      // Files the person added from a device are theirs, not something the session made.
      if (isSkippedSegment(e.name) || e.name === DROP_FOLDER) continue;
      const full = path.join(dir, e.name);
      if (e.isFile()) {
        await consider(full);
        continue;
      }
      // A folder, or something that says it is a link (a junction, a symbolic link, a cloud placeholder).
      // Only a folder that really is where it appears to be is entered; a link to a file is judged by where it leads.
      const real = await fs.promises.realpath(full).catch(() => null);
      const st = real === null ? null : await fs.promises.stat(real).catch(() => null);
      if (st?.isDirectory()) {
        if (depth < MAX_DEPTH && real === full) await walk(full, depth + 1);
      } else if (st?.isFile()) await consider(full);
    }
  };

  if (!broad) await walk(root, 1);
  for (const w of input.written ?? []) await consider(path.resolve(root, w));
  return { files: [...found.values()].sort((a, b) => b.changedMs - a.changedMs || (a.path < b.path ? -1 : 1)), broad, truncated };
}

/** The paths named by Write and Edit calls in the transcript since the turn began. */
export async function writtenPaths(transcript: string, sinceMs: number): Promise<string[]> {
  const out = new Set<string>();
  const stream = fs.createReadStream(transcript, { encoding: 'utf8' });
  try {
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes('"tool_use"')) continue;
      let j: unknown;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isPlainObject(j) || j['type'] !== 'assistant' || !isPlainObject(j['message'])) continue;
      const at = typeof j['timestamp'] === 'string' ? Date.parse(j['timestamp']) : NaN;
      if (!(at >= sinceMs - CLOCK_SLACK_MS)) continue;
      const content = j['message']['content'];
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (!isPlainObject(b) || b['type'] !== 'tool_use' || (b['name'] !== 'Write' && b['name'] !== 'Edit') || !isPlainObject(b['input'])) continue;
        const p = b['input']['file_path'];
        if (typeof p === 'string' && p.length <= 1024 && out.size < 500) out.add(p);
      }
    }
  } catch {
    return [...out];
  } finally {
    stream.destroy();
  }
  return [...out];
}

/**
 * Adds a turn's files to the session's list. A file made again moves to the newest turn. Only the
 * first MADE_MAX_OPENABLE_PER_TURN pictures and PDFs of a turn can be opened; the rest of the turn
 * is names and sizes. The list keeps the newest MADE_MAX_LISTED files.
 */
export function addTurn(
  before: readonly MadeEntry[],
  found: readonly FoundFile[],
  atSeconds: number,
  newId: () => string,
  cleanName: (name: string) => string,
): { files: MadeEntry[]; dropped: number } {
  let openable = 0;
  const added: MadeEntry[] = found.map((f) => {
    const type = f.type !== null && openable < C.MADE_MAX_OPENABLE_PER_TURN ? f.type : null;
    if (type !== null) openable++;
    return {
      id: newId(),
      name: cleanName(f.name),
      size: f.size,
      type,
      ...(type !== null && f.pages ? { pages: f.pages } : {}),
      at: atSeconds,
      path: f.path,
    };
  });
  const again = new Set(added.map((a) => a.path));
  // Openable files first within a turn, so a long turn's pictures are not crowded out by its source files.
  added.sort((a, b) => Number(a.type === null) - Number(b.type === null));
  const all = [...added, ...before.filter((b) => !again.has(b.path))];
  return { files: all.slice(0, C.MADE_MAX_LISTED), dropped: Math.max(0, all.length - C.MADE_MAX_LISTED) };
}

/**
 * The bytes of a listed file, read again with every check made again, or null when it is gone, has
 * left the folder, or is no longer a picture or PDF of an allowed size.
 */
export async function readForSending(folder: string, entry: MadeEntry): Promise<Buffer | null> {
  if (entry.type === null) return null;
  const root = await realFolder(folder);
  if (!root || (await allowedPath(root, entry.path)) !== entry.path) return null;
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(entry.path, 'r');
    const st = await handle.stat();
    if (!st.isFile() || st.size === 0 || st.size > C.MADE_MAX_FILE_BYTES) return null;
    const bytes = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const { bytesRead } = await handle.read(bytes, got, st.size - got, got);
      if (bytesRead === 0) return null;
      got += bytesRead;
    }
    const head = readHead(bytes);
    return head.type !== null && !head.key ? bytes : null;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
