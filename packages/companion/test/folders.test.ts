import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runCli } from '../src/commands.js';
import { addFolder, folderRefusal, folderUnchanged, loadFolders, removeFolder } from '../src/folders.js';
import { cleanupTemps, tempDir } from './helpers/harness.js';

afterAll(cleanupTemps);

const real = (): string => fs.realpathSync.native(tempDir());

describe('folders that may not be offered', () => {
  const win = { platform: 'win32' as const, homeDir: 'C:\\Users\\sam', env: { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramData: 'C:\\ProgramData' } };
  it.each([
    'C:\\', 'D:\\', 'C:\\Users', 'C:\\Users\\sam', 'c:\\users\\SAM', 'C:\\Users\\sam\\.claude', 'C:\\work\\app\\.claude\\x', 'C:\\Users\\sam\\.dashlamp\\app',
    'C:\\Windows', 'C:\\Windows\\System32', 'C:\\Program Files\\x', 'C:\\Program Files (x86)', 'C:\\ProgramData\\x', 'C:\\Users\\sam\\AppData', 'C:\\Users\\sam\\AppData\\Roaming\\x', 'C:\\Users\\sam\\AppData\\Local\\Temp',
    '\\\\server\\share', '//server/share/x',
  ])('Windows: %s', (dir) => expect(folderRefusal(dir, win)).not.toBeNull());

  it.each(['C:\\work\\app', 'D:\\projects', 'C:\\Users\\sam\\Documents\\app', 'C:\\Users\\sam\\AppData\\Local\\Temp\\scratch'])('Windows allows %s', (dir) =>
    expect(folderRefusal(dir, win)).toBeNull(),
  );

  const mac = { platform: 'darwin' as const, homeDir: '/Users/sam', env: {} };
  it.each(['/', '/Users', '/Users/sam', '/Users/sam/.claude', '/usr/local/x', '/etc', '/System/x', '/Users/sam/Library/x', '/private/var/db', '//server/x'])('macOS: %s', (dir) =>
    expect(folderRefusal(dir, mac)).not.toBeNull(),
  );
  it.each(['/Users/sam/code/app', '/private/var/folders/ab/T/x', '/srv/app'])('macOS allows %s', (dir) => expect(folderRefusal(dir, mac)).toBeNull());
});

describe('a home folder reached through a link', () => {
  // The same fault a short 8.3 name or a symlink would cause: the home as given is not where it really is.
  it('is still refused at its real path, and so is what contains it', () => {
    const root = real();
    const home = path.join(root, 'people', 'sam');
    fs.mkdirSync(path.join(home, 'project'), { recursive: true });
    const linked = path.join(root, 'linked-home');
    fs.symlinkSync(home, linked, 'junction');
    const rules = { homeDir: linked, env: {} };
    expect(folderRefusal(home, rules)).toMatch(/your whole home folder/);
    expect(folderRefusal(path.join(root, 'people'), rules)).toMatch(/contains your whole home folder/);
    // The spelling it was given by is refused as before, and a project inside it is still allowed.
    expect(folderRefusal(linked, rules)).toMatch(/your whole home folder/);
    expect(folderRefusal(path.join(home, 'project'), rules)).toBeNull();
  });
});

describe('the list', () => {
  it('adds by real path only, names folders by their own name, and removes', () => {
    const home = tempDir();
    const root = real();
    const a = path.join(root, 'one', 'app');
    const b = path.join(root, 'two', 'app');
    fs.mkdirSync(a, { recursive: true });
    fs.mkdirSync(b, { recursive: true });
    expect(addFolder(home, a)).toMatchObject({ ok: true, already: false, folder: { label: 'app', path: a } });
    expect(addFolder(home, a)).toMatchObject({ ok: true, already: true });
    expect(addFolder(home, b)).toMatchObject({ ok: true, folder: { label: 'app (2)' } });
    const link = path.join(root, 'link');
    fs.symlinkSync(a, link, 'junction');
    expect(addFolder(home, link)).toMatchObject({ ok: false });
    expect(addFolder(home, path.join(root, 'missing'))).toMatchObject({ ok: false });
    expect(folderUnchanged(loadFolders(home)[0]!)).toBe(true);
    fs.rmdirSync(a);
    expect(folderUnchanged(loadFolders(home)[0]!)).toBe(false);
    expect(removeFolder(home, 'app (2)')).toBe(true);
    expect(removeFolder(home, a)).toBe(true);
    expect(removeFolder(home, a)).toBe(false);
    expect(loadFolders(home)).toEqual([]);
  });

  it('is kept by dashlamp folders add, list and remove', async () => {
    const home = tempDir();
    const dir = path.join(real(), 'pond');
    fs.mkdirSync(dir);
    const lines: string[] = [];
    const io = { out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), env: { DASHLAMP_HOME: home } };
    expect(await runCli(['folders', 'add', dir], io)).toBe(0);
    expect(await runCli(['folders', 'list'], io)).toBe(0);
    expect(lines.join('\n')).toContain(dir);
    expect(await runCli(['folders', 'remove', dir], io)).toBe(0);
    expect(await runCli(['folders', 'add', home], { ...io, env: { DASHLAMP_HOME: home } })).toBe(1);
    expect(loadFolders(home)).toEqual([]);
  });
});
