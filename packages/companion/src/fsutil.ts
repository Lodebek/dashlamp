import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Writes a file atomically: write a temporary file next to it, then rename over the target.
 * A crash leaves either the old file or the new one, never half of each.
 *
 * `mode` 0o600 makes the file owner-only on macOS and Linux. On Windows Node ignores the mode
 * (beyond the read-only bit); the file inherits the ACL of the folder it is in. The default ACL of
 * a folder under the user's profile (C:\Users\<you>) grants access to that user, SYSTEM and the
 * Administrators group only, so other standard users on the machine cannot read it, but an
 * administrator can. We do not change ACLs ourselves.
 */
export function writeFileAtomic(file: string, data: string, mode?: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, data, mode === undefined ? undefined : { mode });
  // Windows can refuse a rename briefly while another process (an antivirus scan, an editor)
  // has the target open. Retry a few times before giving up.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (attempt < 5 && RETRYABLE.has(code)) {
        sleepSync(20 * (attempt + 1));
        continue;
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw e;
    }
  }
  if (mode !== undefined && process.platform !== 'win32') {
    try {
      fs.chmodSync(file, mode);
    } catch {
      /* best effort */
    }
  }
}

export function writeJsonAtomic(file: string, value: unknown, mode?: number): void {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', mode);
}

export type ReadJson<T> = { status: 'ok'; value: T } | { status: 'missing' } | { status: 'corrupt' };

export function readJsonFile<T = unknown>(file: string): ReadJson<T> {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { status: 'missing' };
    return { status: 'corrupt' };
  }
  try {
    return { status: 'ok', value: JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw) as T };
  } catch {
    return { status: 'corrupt' };
  }
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
