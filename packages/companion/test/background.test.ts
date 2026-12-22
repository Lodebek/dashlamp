import { describe, expect, it } from 'vitest';
import { autostartState, cliPath, setAutostart, startCommandLine } from '../src/background.js';

describe('start at sign-in', () => {
  it('the stored command names this installation, quoted, and starts in the background', () => {
    const line = startCommandLine();
    expect(line).toBe(`"${process.execPath}" "${cliPath()}" start --detach`);
  });

  it('a state folder the person chose is carried in the command, quoted', () => {
    expect(startCommandLine('C:\\Users\\Some One\\dl home')).toMatch(/ start --detach --home "C:\\Users\\Some One\\dl home"$/);
  });

  it('refuses any registry key outside the current user\'s own software settings', () => {
    for (const key of ['HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'HKCU\\Environment', 'HKCU\\Software\\X" /ve /d calc', 'HKCU\\Software\\..\\..\\Y']) {
      if (process.platform === 'win32') {
        expect(() => autostartState({ key }), key).toThrow(/must be under HKCU\\Software/);
        expect(() => setAutostart(true, { key }), key).toThrow(/must be under HKCU\\Software/);
      }
    }
  });

  it('says so on systems where it is not built, and changes nothing', () => {
    expect(autostartState({ platform: 'linux' })).toEqual({ supported: false, command: null, current: false });
    expect(setAutostart(true, { platform: 'darwin' })).toEqual({ supported: false, command: null, current: false });
  });
});
