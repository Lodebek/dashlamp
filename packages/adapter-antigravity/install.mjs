// Installs and removes DashLamp's entry in an Antigravity hooks.json file.
//
// Antigravity's file maps hook names to objects, so ours is a single named entry, "dashlamp".
// Install replaces only that entry; uninstall deletes only that entry. A backup is written before
// any change, and a file that is not a JSON object is refused without writing.
//
// Windows. Antigravity runs each hook command through cmd.exe (documented), but not how it calls
// cmd.exe (not documented). Tried with the real cmd.exe on Windows 11 (notes/ANTIGRAVITY-BUILD.md):
// a command of several quoted parts ("C:/Program Files/nodejs/node.exe" "<hook>" "Stop" ...) works
// under `cmd /d /s /c "<command>"` (Node's shell: true) but breaks under a plain
// `cmd /c <command>`, which strips its first and last quote. So on Windows the stored command is
// only the path of a small .cmd file, one per event, that holds the whole node command:
//
//   - The wrappers sit beside the hook script (in the installed program that is
//     <state folder>/app/hooks, under the person's own state folder) and name it as "%~dp0<name>",
//     so the hook path is never written into the file, whatever letters it holds.
//   - Their names carry 8 hex digits of the hooks file's path, so two hooks files that point at the
//     same hook script (a test and a real installation) never share, or delete, each other's wrappers.
//   - The stored command is the bare wrapper path when that path holds nothing cmd.exe reads
//     specially (works however cmd.exe is called, including Go's default argument quoting), else
//     the path in one pair of double quotes (works with `cmd /d /s /c "..."` and `cmd /c ...`; not
//     with Go's default quoting). A path holding " % ! & < > ( ) @ ^ | or a control character is
//     refused: there is no form cmd.exe reads the same way in every invocation.
//   - Inside the wrapper: delayed expansion is switched off (a ! in Node's path), % in Node's path
//     is written %%, and a Node path outside plain ASCII is refused (cmd.exe reads .cmd files in the
//     console code page, not UTF-8; tried: such a path is not found).
//   - No arguments reach the wrapper and nothing from the agent is ever put on a command line: the
//     payload arrives on stdin, which cmd.exe passes to node untouched, as it does stdout and the
//     exit code (tried).
//
// macOS and Linux: one command line with every part single-quoted, as before.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENTRY_NAME = 'dashlamp';
export const MARKER = '--dashlamp-hook';
export const TIMEOUTS = { SessionStart: 10, Stop: 3600 };
export const EVENTS = ['SessionStart', 'Stop'];
const MAX_WAIT_MARGIN_SECONDS = 20;

/** dashlamp-antigravity-<event>-<8 hex>.cmd */
export const WRAPPER_NAME_RE = /^dashlamp-antigravity-(sessionstart|stop)-[0-9a-f]{8}\.cmd$/;
const WRAPPER_HEAD = 'rem DashLamp hook wrapper for Google Antigravity.';

/** Outside quotes, cmd.exe splits or reinterprets on these (and expands % and !). */
const BARE_UNSAFE = /[\s"%!&<>()@^|,;=\x00-\x1f\x7f]/;
/** Inside quotes these still act, or make a plain `cmd /c` drop the quotes. */
const QUOTED_UNSAFE = /["%!&<>()@^|\x00-\x1f\x7f]/;

export class HooksFileError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HooksFileError';
    this.code = code;
  }
}

export function hookScriptPath() {
  return fileURLToPath(new URL('./hook.mjs', import.meta.url)).replace(/\\/g, '/');
}

/** Global hooks file for the Antigravity app, CLI and IDE: ~/.gemini/config/hooks.json. */
export function defaultHooksPath() {
  return path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** POSIX shell quoting for one part of the command: single quotes, a single quote inside written as '\''. */
export function q(s) {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Eight hex digits naming one hooks file. */
export function fileTag(hooksFile) {
  const p = path.win32.resolve(hooksFile);
  return createHash('sha256').update(p.toLowerCase()).digest('hex').slice(0, 8);
}

/** Where the wrapper for one event goes: beside the hook script. */
export function wrapperPath(hookPath, hooksFile, event) {
  return path.win32.join(path.win32.resolve(path.win32.dirname(hookPath)), `dashlamp-antigravity-${event.toLowerCase()}-${fileTag(hooksFile)}.cmd`);
}

/** What goes in the hooks file for a wrapper: bare when that is safe, else in one pair of quotes, else refused. */
export function storedCommand(wrapper) {
  if (!BARE_UNSAFE.test(wrapper)) return wrapper;
  if (!QUOTED_UNSAFE.test(wrapper)) return `"${wrapper}"`;
  throw new HooksFileError(
    'UNSAFE_PATH',
    `Cannot write a hook command for ${JSON.stringify(wrapper)} that cmd.exe reads the same way however Antigravity calls it: the folder name holds one of " % ! & < > ( ) @ ^ | or a control character. Nothing was changed.`,
  );
}

function wrapperArgs(event) {
  return event === 'Stop' ? ['--max-wait', String(TIMEOUTS.Stop - MAX_WAIT_MARGIN_SECONDS)] : [];
}

/**
 * The text of one wrapper. `node` is an absolute path, written as it is (with % doubled);
 * `hookName` is the hook script's file name beside the wrapper.
 */
export function wrapperText({ node, hookName, event }) {
  const nodePath = node.replace(/\//g, '\\');
  if (!/^[\x20-\x7e]+$/.test(nodePath) || nodePath.includes('"') || !path.win32.isAbsolute(nodePath)) {
    throw new HooksFileError(
      'UNSAFE_PATH',
      `Node is at ${JSON.stringify(node)}. A .cmd file cannot name that path reliably (cmd.exe reads such files in the console's code page, so only plain ASCII letters are safe). Install Node in a folder such as C:\\Program Files\\nodejs and run this again. Nothing was changed.`,
    );
  }
  if (!/^[A-Za-z0-9._-]+$/.test(hookName)) {
    throw new HooksFileError('UNSAFE_PATH', `Cannot name the hook script ${JSON.stringify(hookName)} in a .cmd file. Nothing was changed.`);
  }
  if (!EVENTS.includes(event)) throw new HooksFileError('BAD_EVENT', `Unknown event ${event}.`);
  const line = [`"${nodePath.replace(/%/g, '%%')}"`, `"%~dp0${hookName}"`, event, ...wrapperArgs(event), MARKER].join(' ');
  return [
    '@echo off',
    `${WRAPPER_HEAD} Event ${event}. Written by dashlamp install-hooks --antigravity and removed by dashlamp uninstall-hooks --antigravity.`,
    'setlocal DisableDelayedExpansion',
    line,
    'exit /b %ERRORLEVEL%',
    '',
  ].join('\r\n');
}

function isOurWrapperText(text) {
  return typeof text === 'string' && text.split(/\r?\n/)[1]?.startsWith(WRAPPER_HEAD) === true;
}

/**
 * The wrappers for one hooks file (Windows), each with its path, text and stored command.
 * Pure: reads and writes nothing. Throws HooksFileError('UNSAFE_PATH') when no safe form exists.
 * @param {{hooksFile?: string, hookPath?: string, node?: string}} opts
 */
export function buildWrappers(opts = {}) {
  const hooksFile = opts.hooksFile ?? defaultHooksPath();
  const hookPath = opts.hookPath ?? hookScriptPath();
  const node = opts.node ?? process.execPath;
  const hookName = path.win32.basename(hookPath);
  return EVENTS.map((event) => {
    const p = wrapperPath(hookPath, hooksFile, event);
    return { event, path: p, command: storedCommand(p), text: wrapperText({ node, hookName, event }) };
  });
}

/**
 * The entry DashLamp adds. On Windows each command is a wrapper path (see buildWrappers); elsewhere
 * the absolute Node path, the hook and its arguments, each single-quoted. The Node path is never a
 * bare "node": a bare name is looked up when the hook runs, on Windows starting in the current
 * folder (the agent's repository), so a planted node.exe there would run on every hook.
 * @param {{hooksFile?: string, hookPath?: string, node?: string, platform?: string}} opts
 */
export function buildEntry(opts = {}) {
  const platform = opts.platform ?? process.platform;
  let command;
  if (platform === 'win32') {
    const byEvent = Object.fromEntries(buildWrappers(opts).map((w) => [w.event, w.command]));
    command = (event) => byEvent[event];
  } else {
    const node = opts.node ?? process.execPath;
    const hookPath = opts.hookPath ?? hookScriptPath();
    command = (event) => [node, hookPath, event, ...wrapperArgs(event), MARKER].map((part) => q(part)).join(' ');
  }
  return {
    enabled: true,
    SessionStart: [{ type: 'command', command: command('SessionStart'), timeout: TIMEOUTS.SessionStart }],
    Stop: [{ type: 'command', command: command('Stop'), timeout: TIMEOUTS.Stop }],
  };
}

/** Wrapper files an entry's commands point at (only names DashLamp writes; anything else is ignored). */
function wrappersOf(entry) {
  if (!isPlainObject(entry)) return [];
  const out = [];
  for (const event of EVENTS) {
    const list = entry[event];
    if (!Array.isArray(list)) continue;
    for (const h of list) {
      if (!isPlainObject(h) || typeof h.command !== 'string') continue;
      const c = h.command.trim();
      const p = c.length > 1 && c.startsWith('"') && c.endsWith('"') ? c.slice(1, -1) : c;
      if (path.win32.isAbsolute(p) && WRAPPER_NAME_RE.test(path.win32.basename(p)) && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    throw new HooksFileError('UNREADABLE', `Cannot read ${file}: ${e && e.message}`);
  }
}

/** Deletes a wrapper if it is one of ours. True when it was deleted. */
function removeWrapper(file) {
  const text = readText(file);
  if (text === null || !isOurWrapperText(text)) return false;
  fs.unlinkSync(file);
  return true;
}

function read(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { exists: false, raw: null, data: {} };
    throw new HooksFileError('UNREADABLE', `Cannot read ${file}: ${e && e.message}`);
  }
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (text.trim() === '') return { exists: true, raw, data: {} };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HooksFileError('MALFORMED', `${file} is not valid JSON. Fix it by hand first; nothing was changed.`);
  }
  if (!isPlainObject(data)) throw new HooksFileError('MALFORMED', `${file} does not hold a JSON object. Nothing was changed.`);
  return { exists: true, raw, data };
}

function backup(file, raw, now) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  let p = `${file}.dashlamp-backup-${stamp}`;
  for (let i = 1; fs.existsSync(p); i++) p = `${file}.dashlamp-backup-${stamp}-${i}`;
  fs.writeFileSync(p, raw, { flag: 'wx' });
  return p;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, { flag: 'wx' });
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

const samePath = (a, b) => path.win32.resolve(a).toLowerCase() === path.win32.resolve(b).toLowerCase();

/** @param {{hooksFile?: string, hookPath?: string, node?: string, now?: Date}} opts */
export function installHooks(opts = {}) {
  const hooksFile = opts.hooksFile ?? defaultHooksPath();
  const hookPath = opts.hookPath ?? hookScriptPath();
  const { exists, raw, data } = read(hooksFile);
  const win = process.platform === 'win32';
  // Everything that can be refused is refused here, before anything is written.
  const wrappers = win ? buildWrappers({ ...opts, hooksFile, hookPath }) : [];
  const entry = buildEntry({ ...opts, hooksFile, hookPath, platform: process.platform });
  if (win && !fs.existsSync(hookPath)) {
    throw new HooksFileError('NO_HOOK', `The hook script ${hookPath} is not there, so a wrapper beside it would run nothing. Nothing was changed.`);
  }
  const toWrite = [];
  for (const w of wrappers) {
    const have = readText(w.path);
    if (have === w.text) continue;
    if (have !== null && !isOurWrapperText(have)) {
      throw new HooksFileError('NOT_OURS', `${w.path} exists and was not written by DashLamp. Nothing was changed.`);
    }
    toWrite.push(w);
  }
  const previous = wrappersOf(data[ENTRY_NAME]);

  // Wrappers first, so the hooks file never names one that is not there yet.
  for (const w of toWrite) writeAtomic(w.path, w.text);
  let changed = toWrite.length > 0;
  let backupPath = null;
  if (JSON.stringify(data[ENTRY_NAME]) !== JSON.stringify(entry)) {
    data[ENTRY_NAME] = entry;
    backupPath = exists && raw !== null ? backup(hooksFile, raw, opts.now ?? new Date()) : null;
    writeAtomic(hooksFile, JSON.stringify(data, null, 2) + '\n');
    changed = true;
  }
  // The hook script moved (another layout): the wrappers the old entry used are no longer named.
  for (const old of previous) if (!wrappers.some((w) => samePath(w.path, old))) removeWrapper(old);
  return { hooksFile, changed, backupPath, wrappers: wrappers.map((w) => w.path) };
}

/** @param {{hooksFile?: string, now?: Date}} opts */
export function uninstallHooks(opts = {}) {
  const hooksFile = opts.hooksFile ?? defaultHooksPath();
  const { exists, raw, data } = read(hooksFile);
  if (!exists || !(ENTRY_NAME in data)) return { hooksFile, changed: false, backupPath: null, removedWrappers: [] };
  const wrappers = wrappersOf(data[ENTRY_NAME]);
  delete data[ENTRY_NAME];
  const backupPath = backup(hooksFile, raw, opts.now ?? new Date());
  // The hooks file first, so it never names a wrapper that is gone.
  writeAtomic(hooksFile, JSON.stringify(data, null, 2) + '\n');
  const removedWrappers = wrappers.filter((w) => removeWrapper(w));
  return { hooksFile, changed: true, backupPath, removedWrappers };
}

/**
 * On Windows an entry counts as installed only when its Stop command is one of our wrappers and
 * that file is there. An entry written before wrappers (several quoted parts, which a plain
 * `cmd /c` breaks) counts as not installed, so `dashlamp doctor` says to run the installer again.
 * @param {{hooksFile?: string}} opts
 */
export function hooksStatus(opts = {}) {
  const hooksFile = opts.hooksFile ?? defaultHooksPath();
  const { data } = read(hooksFile);
  const entry = data[ENTRY_NAME];
  let installed = isPlainObject(entry) && entry.enabled !== false && Array.isArray(entry.Stop) && entry.Stop.length > 0;
  if (installed && process.platform === 'win32') {
    const stop = wrappersOf({ Stop: entry.Stop });
    installed = stop.length > 0 && stop.every((p) => isOurWrapperText(readText(p)));
  }
  return { hooksFile, installed };
}

// ---------------------------------------------------------------------------
// The sidecar (sidecar.mjs): the Antigravity app runs it, and it hands replies to conversations.
//
// It is one folder, <config folder>/sidecars/dashlamp/sidecar.json, and one entry,
// sidecars.dashlamp, in <config folder>/config.json (global sidecars are off until enabled there
// or on the app's Automations page). The config folder is the one the hooks file is in. Only that
// folder's sidecar.json and that entry are written or removed.
// ---------------------------------------------------------------------------

export const SIDECAR_ID = 'dashlamp';
export const SIDECAR_MARKER = '--dashlamp-sidecar';

export function sidecarScriptPath() {
  return fileURLToPath(new URL('./sidecar.mjs', import.meta.url));
}

export function sidecarPaths(hooksFile = defaultHooksPath()) {
  const dir = path.dirname(hooksFile);
  return { sidecarFile: path.join(dir, 'sidecars', SIDECAR_ID, 'sidecar.json'), configFile: path.join(dir, 'config.json') };
}

export function buildSidecar(opts = {}) {
  return {
    display_name: 'DashLamp replies',
    description: 'Hands the replies you send from your devices to your Antigravity conversations.',
    command: opts.node ?? process.execPath,
    args: [opts.sidecarPath ?? sidecarScriptPath(), SIDECAR_MARKER],
    restart_policy: 'always',
    ...(opts.stateHome ? { env: { DASHLAMP_HOME: opts.stateHome } } : {}),
  };
}

const isOurSidecar = (data) => Array.isArray(data.args) && data.args.includes(SIDECAR_MARKER);

/** config.json and our entry in it, refusing a shape that writing would damage. */
function readConfig(configFile) {
  const config = read(configFile);
  const all = config.data.sidecars;
  if (all !== undefined && !isPlainObject(all)) throw new HooksFileError('MALFORMED', `"sidecars" in ${configFile} is not an object. Nothing was changed.`);
  const entry = all?.[SIDECAR_ID];
  if (entry !== undefined && !isPlainObject(entry)) throw new HooksFileError('MALFORMED', `"sidecars.${SIDECAR_ID}" in ${configFile} is not an object. Nothing was changed.`);
  return { ...config, entry };
}

/** @param {{hooksFile?: string, sidecarPath?: string, node?: string, stateHome?: string, now?: Date}} opts */
export function installSidecar(opts = {}) {
  const { sidecarFile, configFile } = sidecarPaths(opts.hooksFile);
  const now = opts.now ?? new Date();
  // Both files are read, and refused if need be, before either is written.
  const have = read(sidecarFile);
  if (have.exists && !isOurSidecar(have.data)) throw new HooksFileError('NOT_OURS', `${sidecarFile} exists and was not written by DashLamp. Nothing was changed.`);
  const config = readConfig(configFile);
  const want = JSON.stringify(buildSidecar(opts), null, 2) + '\n';
  let changed = false;
  if (have.raw !== want) {
    writeAtomic(sidecarFile, want);
    changed = true;
  }
  let backupPath = null;
  let enabled = config.entry?.enabled === true;
  // Turned off by the person (enabled: false) stays off.
  if (config.entry?.enabled === undefined) {
    const data = config.data;
    data.sidecars = { ...data.sidecars, [SIDECAR_ID]: { ...config.entry, enabled: true } };
    backupPath = config.exists ? backup(configFile, config.raw, now) : null;
    writeAtomic(configFile, JSON.stringify(data, null, 2) + '\n');
    changed = true;
    enabled = true;
  }
  return { sidecarFile, configFile, changed, enabled, backupPath };
}

/** @param {{hooksFile?: string, now?: Date}} opts */
export function uninstallSidecar(opts = {}) {
  const { sidecarFile, configFile } = sidecarPaths(opts.hooksFile);
  const have = read(sidecarFile);
  // Somebody else's sidecar of the same name keeps its file and its entry.
  if (have.exists && !isOurSidecar(have.data)) return { sidecarFile, configFile, changed: false, backupPath: null };
  const config = readConfig(configFile);
  let changed = false;
  let backupPath = null;
  if (config.entry !== undefined) {
    const data = config.data;
    delete data.sidecars[SIDECAR_ID];
    if (Object.keys(data.sidecars).length === 0) delete data.sidecars;
    backupPath = backup(configFile, config.raw, opts.now ?? new Date());
    writeAtomic(configFile, JSON.stringify(data, null, 2) + '\n');
    changed = true;
  }
  if (have.exists) {
    fs.unlinkSync(sidecarFile);
    try {
      fs.rmdirSync(path.dirname(sidecarFile));
    } catch {
      /* something else is in the folder; it stays */
    }
    changed = true;
  }
  return { sidecarFile, configFile, changed, backupPath };
}

/** @param {{hooksFile?: string}} opts */
export function sidecarStatus(opts = {}) {
  const { sidecarFile, configFile } = sidecarPaths(opts.hooksFile);
  const have = read(sidecarFile);
  const script = have.data.args?.[0];
  const installed = have.exists && isOurSidecar(have.data) && typeof script === 'string' && fs.existsSync(script);
  return { sidecarFile, configFile, installed, enabled: readConfig(configFile).entry?.enabled === true };
}
