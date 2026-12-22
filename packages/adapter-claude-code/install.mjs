// Installs and removes DashLamp's hook entries in a Claude Code settings file.
//
// - Merges into the file given by path; everything that is not ours is preserved.
// - Idempotent: installing twice gives the same file; nothing is written when nothing changes.
// - Writes a timestamped backup of the original before any change.
// - Our entries are recognised by the marker argument MARKER, so uninstall removes only them.
// - Refuses a file that is not valid JSON (or has a hooks section of the wrong shape) without writing.
// - Uses the exec form (command plus args, no shell), which Claude Code documents as the
//   Windows-safe form. The shell form is available as an option.
// - The command is the absolute path of the Node binary that runs the installer, never a bare
//   "node": a bare name is looked up at run time, and on Windows that lookup starts in the current
//   folder, which is the repository the agent is working in. A node.exe planted in a repository
//   would otherwise run on every hook. In the shell form every part is quoted.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = '--dashlamp-hook';
export const STRATEGIES = ['rewake', 'block-when-away', 'block-always'];

/** Seconds. Blocking events get an hour; the companion answers before then (see its hold timeouts). */
export const TIMEOUTS = {
  SessionStart: 10,
  UserPromptSubmit: 10,
  Stop: 3600,
  // The standing listener (listener/PROTOCOL.md) waits as long as Claude Code allows us to ask for.
  Listener: 604800,
  PermissionRequest: 3600,
  Notification: 10,
  // SessionEnd shares a 1.5 s default budget; a per-hook timeout raises it (up to 60 s).
  SessionEnd: 5,
};

/** The hook gives up on its own this many seconds before Claude Code would cancel it. */
const MAX_WAIT_MARGIN_SECONDS = 20;

export class SettingsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SettingsError';
    this.code = code;
  }
}

export function hookScriptPath() {
  return toForwardSlashes(fileURLToPath(new URL('./hook.mjs', import.meta.url)));
}

export function defaultSettingsPath() {
  return path.join(os.homedir(), '.claude', 'settings.json');
}

function toForwardSlashes(p) {
  return p.replace(/\\/g, '/');
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function handler({ node, hookPath, form, event, extraArgs, timeout, extra }) {
  const args = [hookPath, event, ...extraArgs, MARKER];
  const h =
    form === 'shell'
      ? { type: 'command', command: [node, ...args].map((a) => quote(a)).join(' ') }
      : { type: 'command', command: node, args };
  return { ...h, timeout, ...extra };
}

/**
 * Quotes one part of a shell-form command, always. Windows: double quotes; a part holding a
 * character that cmd.exe or a POSIX shell would still interpret inside them (" % $ ` or a line
 * break) is refused, because no single quoting is safe for both. Elsewhere: single quotes, with a
 * single quote inside written as '\''.
 */
export function quote(s, platform = process.platform) {
  if (platform === 'win32') {
    if (/["%$`\r\n]/.test(s)) {
      throw new SettingsError('UNSAFE_PATH', `Cannot write a safe shell command for ${JSON.stringify(s)}. Use the exec form (the default).`);
    }
    return `"${s}"`;
  }
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The Node binary to write into hook commands: the one running this installer, as an absolute path. */
export function nodePath() {
  return toForwardSlashes(process.execPath);
}

/**
 * The entries DashLamp adds, keyed by Claude Code event.
 * @param {{strategy?: string, hookPath?: string, node?: string, form?: 'exec'|'shell'}} opts
 */
export function buildEntries(opts = {}) {
  const strategy = opts.strategy ?? 'block-when-away';
  if (!STRATEGIES.includes(strategy)) throw new SettingsError('BAD_STRATEGY', `Unknown stop strategy: ${strategy}`);
  const base = {
    node: toForwardSlashes(opts.node ?? nodePath()),
    hookPath: toForwardSlashes(opts.hookPath ?? hookScriptPath()),
    form: opts.form === 'shell' ? 'shell' : 'exec',
  };
  const waitArgs = (event) => ['--max-wait', String(TIMEOUTS[event] - MAX_WAIT_MARGIN_SECONDS)];
  const h = (event, extraArgs = [], extra = {}, timeoutEvent = event) =>
    handler({ ...base, event, extraArgs, timeout: TIMEOUTS[timeoutEvent], extra });

  const stop =
    strategy === 'rewake'
      ? h('Stop', ['--mode', 'rewake', ...waitArgs('Stop')], { asyncRewake: true })
      : h('Stop', ['--mode', 'block', ...waitArgs('Stop')]);

  // With a standing listener (rewake only) the Stop hook just reports the stop and returns; the
  // listener, a separate tiny program, is what waits for a reply (see listener-setup.mjs).
  const lis = opts.listener && strategy === 'rewake' ? listenerHandler(opts.listener, opts.form === 'shell') : null;
  const stopHooks = lis ? [h('Stop', ['--mode', 'listen']), lis] : [stop];

  return {
    SessionStart: [{ hooks: lis ? [h('SessionStart'), lis] : [h('SessionStart')] }],
    UserPromptSubmit: [{ hooks: [h('UserPromptSubmit')] }],
    Stop: [{ hooks: stopHooks }],
    PermissionRequest: [{ matcher: '*', hooks: [h('PermissionRequest', waitArgs('PermissionRequest'))] }],
    Notification: [{ hooks: [h('Notification', [], { async: true })] }],
    SessionEnd: [{ hooks: [h('SessionEnd')] }],
  };
}

/** The asyncRewake handler that runs the standing listener. `listener.args` ends with the home folder. */
function listenerHandler(listener, shell) {
  const args = [...listener.args, MARKER];
  const base = shell
    ? { type: 'command', command: [listener.command, ...args].map((a) => quote(a)).join(' ') }
    : { type: 'command', command: listener.command, args };
  return { ...base, timeout: TIMEOUTS.Listener, asyncRewake: true };
}

/** True for the handler listenerHandler() writes. */
export function isListener(h) {
  return isOurs(h) && h.asyncRewake === true && typeof h.timeout === 'number' && h.timeout >= 86400;
}

/** True when a hook handler is one of ours. */
export function isOurs(h) {
  if (!isPlainObject(h)) return false;
  if (Array.isArray(h.args) && h.args.includes(MARKER)) return true;
  return typeof h.command === 'string' && h.command.includes(MARKER);
}

function readSettings(settingsFile) {
  let raw;
  try {
    raw = fs.readFileSync(settingsFile, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { exists: false, raw: null, data: {} };
    throw new SettingsError('UNREADABLE', `Cannot read ${settingsFile}: ${e && e.message}`);
  }
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (text.trim() === '') return { exists: true, raw, data: {} };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SettingsError('MALFORMED', `${settingsFile} is not valid JSON. Fix it by hand first; nothing was changed.`);
  }
  if (!isPlainObject(data)) {
    throw new SettingsError('MALFORMED', `${settingsFile} does not hold a JSON object. Nothing was changed.`);
  }
  if (data.hooks !== undefined) {
    if (!isPlainObject(data.hooks)) {
      throw new SettingsError('MALFORMED', `"hooks" in ${settingsFile} is not an object. Nothing was changed.`);
    }
    for (const [event, groups] of Object.entries(data.hooks)) {
      if (!Array.isArray(groups)) {
        throw new SettingsError('MALFORMED', `"hooks.${event}" in ${settingsFile} is not a list. Nothing was changed.`);
      }
    }
  }
  return { exists: true, raw, data };
}

/**
 * Removes our handlers from a parsed settings object. Returns the number removed.
 * With prune, event lists and the hooks object left empty are deleted (uninstall); without it
 * they stay in place so a reinstall keeps every key where it was.
 */
function stripOurs(data, prune) {
  if (!isPlainObject(data.hooks)) return 0;
  let removed = 0;
  for (const event of Object.keys(data.hooks)) {
    const groups = data.hooks[event];
    const kept = [];
    for (const group of groups) {
      if (!isPlainObject(group) || !Array.isArray(group.hooks)) {
        kept.push(group);
        continue;
      }
      const before = group.hooks.length;
      const hooks = group.hooks.filter((h) => !isOurs(h));
      removed += before - hooks.length;
      if (hooks.length === 0 && before > 0) continue; // the group held only our handlers
      kept.push(hooks.length === before ? group : { ...group, hooks });
    }
    if (kept.length === 0 && prune) delete data.hooks[event];
    else data.hooks[event] = kept;
  }
  if (prune && Object.keys(data.hooks).length === 0) delete data.hooks;
  return removed;
}

function stamp(now) {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function backup(settingsFile, raw, now) {
  let p = `${settingsFile}.dashlamp-backup-${stamp(now)}`;
  for (let i = 1; fs.existsSync(p); i++) p = `${settingsFile}.dashlamp-backup-${stamp(now)}-${i}`;
  fs.writeFileSync(p, raw, { flag: 'wx' });
  return p;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw e;
  }
}

function serialize(data) {
  return JSON.stringify(data, null, 2) + '\n';
}

/**
 * Adds (or refreshes) DashLamp's hooks.
 * @param {{settingsFile?: string, strategy?: string, hookPath?: string, node?: string, form?: 'exec'|'shell', now?: Date}} opts
 * @returns {{settingsFile: string, changed: boolean, backupPath: string|null, events: string[]}}
 */
export function installHooks(opts = {}) {
  const settingsFile = opts.settingsFile ?? defaultSettingsPath();
  const entries = buildEntries(opts);
  const { exists, raw, data } = readSettings(settingsFile);
  const before = exists ? JSON.stringify(data) : null;

  const hadHandlers = isPlainObject(data.hooks)
    ? Object.keys(data.hooks).filter((e) => Array.isArray(data.hooks[e]) && data.hooks[e].length > 0)
    : [];
  stripOurs(data, false);
  if (!isPlainObject(data.hooks)) data.hooks = {};
  for (const [event, groups] of Object.entries(entries)) {
    data.hooks[event] = [...(data.hooks[event] ?? []), ...groups];
  }
  // An event that held only our handlers and that we no longer use (PreToolUse, from installations
  // before December 19, 2026) is taken away rather than left behind as an empty list.
  for (const event of hadHandlers) {
    if (Array.isArray(data.hooks[event]) && data.hooks[event].length === 0) delete data.hooks[event];
  }

  if (before !== null && JSON.stringify(data) === before) {
    return { settingsFile, changed: false, backupPath: null, events: Object.keys(entries) };
  }
  const backupPath = exists && raw !== null ? backup(settingsFile, raw, opts.now ?? new Date()) : null;
  writeAtomic(settingsFile, serialize(data));
  return { settingsFile, changed: true, backupPath, events: Object.keys(entries) };
}

/**
 * Removes only DashLamp's hooks.
 * @param {{settingsFile?: string, now?: Date}} opts
 * @returns {{settingsFile: string, changed: boolean, removed: number, backupPath: string|null}}
 */
export function uninstallHooks(opts = {}) {
  const settingsFile = opts.settingsFile ?? defaultSettingsPath();
  const { exists, raw, data } = readSettings(settingsFile);
  if (!exists) return { settingsFile, changed: false, removed: 0, backupPath: null };
  const removed = stripOurs(data, true);
  if (removed === 0) return { settingsFile, changed: false, removed: 0, backupPath: null };
  const backupPath = backup(settingsFile, raw, opts.now ?? new Date());
  writeAtomic(settingsFile, serialize(data));
  return { settingsFile, changed: true, removed, backupPath };
}

/**
 * What is installed right now. Never writes.
 * @param {{settingsFile?: string}} opts
 * @returns {{settingsFile: string, installed: boolean, events: string[], stopMode: 'block'|'rewake'|null, listener: boolean, oneHourWait: boolean}}
 */
export function hooksStatus(opts = {}) {
  const settingsFile = opts.settingsFile ?? defaultSettingsPath();
  const { data } = readSettings(settingsFile);
  const events = [];
  let stopMode = null;
  let listener = false;
  let oneHourWait = false;
  if (isPlainObject(data.hooks)) {
    for (const [event, groups] of Object.entries(data.hooks)) {
      for (const group of groups) {
        if (!isPlainObject(group) || !Array.isArray(group.hooks)) continue;
        for (const h of group.hooks) {
          if (!isOurs(h)) continue;
          if (!events.includes(event)) events.push(event);
          if (event === 'Stop' && !isListener(h)) {
            if (Array.isArray(h.args) ? h.args.includes('listen') : String(h.command).includes(' listen')) stopMode = stopMode ?? 'rewake';
            else stopMode = h.asyncRewake ? 'rewake' : 'block';
            if (h.asyncRewake && !(Array.isArray(h.args) ? h.args.includes('listen') : String(h.command).includes(' listen'))) oneHourWait = true;
          }
          if (isListener(h)) listener = true;
        }
      }
    }
  }
  const required = ['SessionStart', 'UserPromptSubmit', 'Stop', 'PermissionRequest', 'SessionEnd'];
  return { settingsFile, installed: required.every((e) => events.includes(e)), events, stopMode, listener, oneHourWait };
}
