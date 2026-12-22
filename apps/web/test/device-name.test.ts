import { describe, expect, it } from 'vitest';
import { checkPcName, PC_NAME_MAX } from '../src/lib/device-name';

describe("checking a PC's new name before it is sent", () => {
  it('drops spaces at either end, as the server does, and keeps the ones inside', () => {
    expect(checkPcName('  Workshop  laptop \t', 'Desk PC')).toEqual({ name: 'Workshop  laptop', problem: null, ready: true });
  });

  it('empty or only spaces: nothing to save, but no error shown while the person is still typing', () => {
    for (const raw of ['', '   ', '\u00a0']) expect(checkPcName(raw, 'Desk PC')).toEqual({ name: '', problem: null, ready: false });
  });

  it('unchanged, even with extra spaces around it: nothing to save', () => {
    expect(checkPcName('Desk PC', 'Desk PC').ready).toBe(false);
    expect(checkPcName(' Desk PC ', 'Desk PC')).toEqual({ name: 'Desk PC', problem: null, ready: false });
    expect(checkPcName('desk pc', 'Desk PC').ready).toBe(true);
  });

  it('the server cap is the limit: 60 is fine, 61 says why it is refused', () => {
    expect(PC_NAME_MAX).toBe(60);
    expect(checkPcName('x'.repeat(60), 'Desk PC').ready).toBe(true);
    const long = checkPcName('x'.repeat(61), 'Desk PC');
    expect(long.ready).toBe(false);
    expect(long.problem).toBe('A name can be at most 60 characters.');
  });

  it('refuses line breaks, control characters and text-direction marks the server would refuse', () => {
    for (const raw of ['Desk\nPC', 'Desk\tPC', 'Desk\u0007PC', 'Desk\u202EPC', 'Desk\u2066PC', 'Desk\u200fPC', 'Desk\u0085PC']) {
      const c = checkPcName(raw, 'Desk PC');
      expect(c.ready, JSON.stringify(raw)).toBe(false);
      expect(c.problem, JSON.stringify(raw)).toMatch(/hidden character/);
    }
  });

  it('allows ordinary punctuation, accents and other scripts', () => {
    for (const raw of ["Zoë's PC (upstairs)", 'Büro-Rechner #2', '書斎のPC', 'Desk PC 🖥️']) {
      expect(checkPcName(raw, 'Desk PC').ready, raw).toBe(true);
    }
  });
});

import { deviceIconFor, guessDeviceFromAgent, shownDeviceName } from '../src/lib/device-name';

const UA = {
  chromeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edgeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0',
  androidPhone: 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  pixel: 'Mozilla/5.0 (Linux; Android 12; Pixel 3) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
};

describe('naming a device from its user agent', () => {
  it('names desktop browsers for what they are, with no version numbers', () => {
    expect(guessDeviceFromAgent(UA.chromeWin).name).toBe('Chrome on Windows');
    expect(guessDeviceFromAgent(UA.edgeWin).name).toBe('Edge on Windows');
    expect(guessDeviceFromAgent(UA.safariMac).name).toBe('Safari on Mac');
    expect(guessDeviceFromAgent(UA.firefoxLinux).name).toBe('Firefox on Linux');
  });

  it('names phones and tablets', () => {
    expect(guessDeviceFromAgent(UA.androidPhone)).toEqual({ name: 'Android phone', kind: 'phone' });
    expect(guessDeviceFromAgent(UA.pixel)).toEqual({ name: 'Pixel 3', kind: 'phone' });
    expect(guessDeviceFromAgent(UA.iphone)).toEqual({ name: 'iPhone', kind: 'phone' });
    expect(guessDeviceFromAgent(UA.ipad)).toEqual({ name: 'iPad', kind: 'tablet' });
    expect(guessDeviceFromAgent(UA.safariMac, 5).name).toBe('iPad');
  });

  it('falls back to "Browser"', () => {
    expect(guessDeviceFromAgent('').name).toBe('Browser');
    expect(guessDeviceFromAgent('SomethingOdd/1.0').name).toBe('Browser');
  });
});

describe('showing a stored device', () => {
  it('an old "This browser" that is not the device in use reads "Another browser"', () => {
    expect(shownDeviceName('This browser', false)).toBe('Another browser');
    expect(shownDeviceName('This browser', true)).toBe('This browser');
    expect(shownDeviceName('Pixel 3', false)).toBe('Pixel 3');
    expect(shownDeviceName('Chrome on Windows', false)).toBe('Chrome on Windows');
  });

  it('desktop browsers get the PC icon; phones keep theirs', () => {
    expect(deviceIconFor('tablet', 'Chrome on Windows')).toBe('pc');
    expect(deviceIconFor('tablet', 'This browser')).toBe('pc');
    expect(deviceIconFor('tablet', 'Another browser')).toBe('pc');
    expect(deviceIconFor('tablet', 'iPad')).toBe('tablet');
    expect(deviceIconFor('phone', 'Pixel 3')).toBe('phone');
    expect(deviceIconFor(null, 'Pixel 3')).toBe('phone');
  });
});
