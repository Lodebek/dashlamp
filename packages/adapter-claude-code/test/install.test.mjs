import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildEntries,
  hooksStatus,
  installHooks,
  isOurs,
  MARKER,
  quote,
  SettingsError,
  uninstallHooks,
} from '../install.mjs';
import { tempDir } from './helpers.mjs';

const HOOK = 'C:/tools/dashlamp/hook.mjs';
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const backups = (dir) => fs.readdirSync(dir).filter((n) => n.includes('.dashlamp-backup-'));

function settingsIn(dir, content) {
  const f = path.join(dir, 'settings.json');
  if (content !== undefined) fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  return f;
}

const userSettings = {
  model: 'opus',
  permissions: { allow: ['Bash(npm test)'] },
  hooks: {
    PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'prettier --write' }] }],
    Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
  },
};

describe('installer', () => {
  it('writes a fresh file with every event, exec form, explicit timeouts', () => {
    const dir = tempDir();
    const f = settingsIn(dir);
    const r = installHooks({ settingsFile: f, hookPath: HOOK, strategy: 'block-when-away' });
    expect(r).toMatchObject({ changed: true, backupPath: null });
    const s = read(f);
    expect(Object.keys(s.hooks).sort()).toEqual(
      ['Notification', 'PermissionRequest', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit'].sort(),
    );
    const stop = s.hooks.Stop[0].hooks[0];
    expect(stop).toEqual({
      type: 'command',
      command: process.execPath.replace(/\\/g, '/'),
      args: [HOOK, 'Stop', '--mode', 'block', '--max-wait', '3580', MARKER],
      timeout: 3600,
    });
    expect(s.hooks.PermissionRequest[0].matcher).toBe('*');
    expect(s.hooks.UserPromptSubmit[0].hooks[0].timeout).toBe(10);
    expect(s.hooks.SessionEnd[0].hooks[0].timeout).toBe(5);
    expect(s.hooks.Notification[0].hooks[0].async).toBe(true);
    expect(hooksStatus({ settingsFile: f })).toMatchObject({ installed: true, stopMode: 'block' });
  });

  it('rewake strategy registers a background asyncRewake Stop hook', () => {
    const e = buildEntries({ strategy: 'rewake', hookPath: HOOK });
    const stop = e.Stop[0].hooks[0];
    expect(stop.asyncRewake).toBe(true);
    expect(stop.args).toContain('rewake');
    expect(stop.async).toBeUndefined();
  });

  it('keeps unrelated settings and hooks, writes a backup first', () => {
    const dir = tempDir();
    const f = settingsIn(dir, userSettings);
    const original = fs.readFileSync(f, 'utf8');
    const r = installHooks({ settingsFile: f, hookPath: HOOK });
    expect(r.changed).toBe(true);
    expect(fs.readFileSync(r.backupPath, 'utf8')).toBe(original);
    const s = read(f);
    expect(s.model).toBe('opus');
    expect(s.permissions).toEqual(userSettings.permissions);
    expect(s.hooks.PostToolUse).toEqual(userSettings.hooks.PostToolUse);
    expect(s.hooks.Stop[0]).toEqual(userSettings.hooks.Stop[0]);
    expect(isOurs(s.hooks.Stop[1].hooks[0])).toBe(true);
  });

  it('is idempotent: a second install changes nothing and writes no backup', () => {
    const dir = tempDir();
    const f = settingsIn(dir, userSettings);
    installHooks({ settingsFile: f, hookPath: HOOK });
    const after1 = fs.readFileSync(f, 'utf8');
    const n = backups(dir).length;
    const r = installHooks({ settingsFile: f, hookPath: HOOK });
    expect(r.changed).toBe(false);
    expect(fs.readFileSync(f, 'utf8')).toBe(after1);
    expect(backups(dir).length).toBe(n);
  });

  it('switching strategy replaces our Stop entry instead of adding a second one', () => {
    const dir = tempDir();
    const f = settingsIn(dir, userSettings);
    installHooks({ settingsFile: f, hookPath: HOOK, strategy: 'block-always' });
    installHooks({ settingsFile: f, hookPath: HOOK, strategy: 'rewake' });
    const ours = read(f).hooks.Stop.flatMap((g) => g.hooks).filter(isOurs);
    expect(ours).toHaveLength(1);
    expect(ours[0].asyncRewake).toBe(true);
  });

  it('installing over an older installation takes away its PreToolUse hook for question boxes', async () => {
    const dir = tempDir();
    const f = settingsIn(dir);
    installHooks({ settingsFile: f, hookPath: HOOK, strategy: 'rewake' });
    const old = read(f);
    old.hooks.PreToolUse = [
      { matcher: 'AskUserQuestion', hooks: [{ type: 'command', command: process.execPath.replace(/\\/g, '/'), args: [HOOK, 'PreToolUse', '--max-wait', '3580', MARKER], timeout: 3600 }] },
      { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo not-ours' }] },
    ];
    fs.writeFileSync(f, JSON.stringify(old, null, 2));
    installHooks({ settingsFile: f, hookPath: HOOK, strategy: 'rewake' });
    const s = read(f);
    expect(s.hooks.PreToolUse).toEqual([{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo not-ours' }] }]);
    expect(s.hooks.PermissionRequest[0].matcher).toBe('*');

    // And when ours was the only handler there, the event goes away altogether.
    const again = read(f);
    again.hooks.PreToolUse = [old.hooks.PreToolUse[0]];
    fs.writeFileSync(f, JSON.stringify(again, null, 2));
    installHooks({ settingsFile: f, hookPath: HOOK, strategy: 'rewake' });
    expect(Object.keys(read(f).hooks)).not.toContain('PreToolUse');
  });

  it('uninstall removes only our entries and restores the original content', () => {
    const dir = tempDir();
    const f = settingsIn(dir, userSettings);
    installHooks({ settingsFile: f, hookPath: HOOK });
    const r = uninstallHooks({ settingsFile: f });
    expect(r.changed).toBe(true);
    expect(r.removed).toBe(6);
    expect(read(f)).toEqual(userSettings);
    expect(hooksStatus({ settingsFile: f })).toMatchObject({ installed: false, events: [] });
  });

  it('uninstall on a file that never had our hooks changes nothing', () => {
    const dir = tempDir();
    const f = settingsIn(dir, userSettings);
    const before = fs.readFileSync(f, 'utf8');
    expect(uninstallHooks({ settingsFile: f })).toMatchObject({ changed: false, removed: 0 });
    expect(fs.readFileSync(f, 'utf8')).toBe(before);
    expect(backups(dir)).toHaveLength(0);
  });

  it('fresh install then uninstall leaves an empty settings object', () => {
    const dir = tempDir();
    const f = settingsIn(dir);
    installHooks({ settingsFile: f, hookPath: HOOK });
    uninstallHooks({ settingsFile: f });
    expect(read(f)).toEqual({});
  });

  it.each([
    ['broken JSON', '{ "hooks": { "Stop": [ '],
    ['a JSON array', '[1, 2]'],
    ['JSON with comments', '{ // my settings\n "model": "opus" }'],
    ['hooks not an object', '{ "hooks": [] }'],
    ['an event that is not a list', '{ "hooks": { "Stop": {} } }'],
  ])('refuses %s without writing anything', (_label, content) => {
    const dir = tempDir();
    const f = settingsIn(dir, content);
    expect(() => installHooks({ settingsFile: f, hookPath: HOOK })).toThrow(SettingsError);
    expect(() => uninstallHooks({ settingsFile: f })).toThrow(SettingsError);
    expect(fs.readFileSync(f, 'utf8')).toBe(content);
    expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  });

  it('accepts a file with a UTF-8 byte order mark', () => {
    const dir = tempDir();
    const f = settingsIn(dir, '\uFEFF{"model":"opus"}');
    installHooks({ settingsFile: f, hookPath: HOOK });
    expect(read(f).model).toBe('opus');
  });

  it('shell form quotes every part, the absolute Node path included', () => {
    const e = buildEntries({ hookPath: 'C:/Program Files/dashlamp/hook.mjs', node: 'C:\\Program Files\\nodejs\\node.exe', form: 'shell' });
    const h = e.Stop[0].hooks[0];
    expect(h.args).toBeUndefined();
    const parts = ['C:/Program Files/nodejs/node.exe', 'C:/Program Files/dashlamp/hook.mjs', 'Stop', '--mode', 'block', '--max-wait', '3580', MARKER];
    expect(h.command).toBe(parts.map((p) => quote(p)).join(' '));
    expect(h.command.startsWith(process.platform === 'win32' ? '"C:/Program Files/nodejs/node.exe" ' : "'C:/Program Files/nodejs/node.exe' ")).toBe(true);
    expect(isOurs(h)).toBe(true);
  });

  it('writes the absolute path of the Node running the installer, never a bare "node"', () => {
    for (const form of ['exec', 'shell']) {
      for (const handlers of Object.values(buildEntries({ hookPath: HOOK, form }))) {
        for (const h of handlers.flatMap((m) => m.hooks)) {
          const program = form === 'exec' ? h.command : h.command.slice(1, h.command.indexOf(h.command[0], 1));
          expect(program).toBe(process.execPath.replace(/\\/g, '/'));
          expect(path.isAbsolute(program)).toBe(true);
        }
      }
    }
  });

  it.each([
    ['win32', 'C:/Program Files/x', '"C:/Program Files/x"'],
    ['win32', 'plain', '"plain"'],
    ['linux', "/home/o'brien/hook.mjs", "'/home/o'\\''brien/hook.mjs'"],
    ['linux', '/opt/$HOME/`id`', "'/opt/$HOME/`id`'"],
  ])('quote on %s: %s -> %s', (platform, input, expected) => {
    expect(quote(input, platform)).toBe(expected);
  });

  it.each(['C:/a"b', 'C:/100%/x', 'C:/a$b', 'C:/a`b', 'C:/a\nb'])('quote on win32 refuses %j, which no quoting makes safe in both cmd and sh', (input) => {
    expect(() => quote(input, 'win32')).toThrow(SettingsError);
  });

  it('refuses an unknown strategy', () => {
    expect(() => buildEntries({ strategy: 'yolo' })).toThrow(SettingsError);
  });
});
