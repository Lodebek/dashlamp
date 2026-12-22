import fs from 'node:fs';

/**
 * Only ids, counts, names and outcomes go in the log. Never reply text, agent text, prompts,
 * tokens or keys. The field type below allows short strings only so that a slip is caught in
 * review: anything longer than MAX_FIELD_CHARS is cut.
 */
export type LogFields = Record<string, string | number | boolean | null | undefined>;

const MAX_FIELD_CHARS = 120;
const MAX_LOG_BYTES = 2 * 1024 * 1024;

export class Logger {
  constructor(
    private readonly file: string | null,
    private readonly echo: boolean = false,
  ) {}

  info(event: string, fields: LogFields = {}): void {
    this.write('info', event, fields);
  }
  warn(event: string, fields: LogFields = {}): void {
    this.write('warn', event, fields);
  }
  error(event: string, fields: LogFields = {}): void {
    this.write('error', event, fields);
  }

  private write(level: string, event: string, fields: LogFields): void {
    const entry: Record<string, unknown> = { at: new Date().toISOString(), level, event };
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) continue;
      entry[k] = typeof v === 'string' && v.length > MAX_FIELD_CHARS ? `${v.slice(0, MAX_FIELD_CHARS)}...` : v;
    }
    const line = JSON.stringify(entry) + '\n';
    if (this.echo) process.stderr.write(line);
    if (!this.file) return;
    try {
      const st = fs.statSync(this.file, { throwIfNoEntry: false });
      if (st && st.size > MAX_LOG_BYTES) fs.renameSync(this.file, `${this.file}.1`);
      fs.appendFileSync(this.file, line);
    } catch {
      // Logging must never take the daemon down.
    }
  }
}

/** A short, text-free description of an error: its code or class name. */
export function errorCode(e: unknown): string {
  if (e && typeof e === 'object') {
    const o = e as { code?: unknown; name?: unknown };
    if (typeof o.code === 'string') return o.code;
    if (typeof o.name === 'string') return o.name;
  }
  return 'unknown';
}
