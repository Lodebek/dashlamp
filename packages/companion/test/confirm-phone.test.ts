/**
 * "Is this device yours?": the PC asks on its own screen about a device the server hands over, and
 * trusts it only on a Yes. The box itself is a stand-in here; the daemon's side is real.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { confirmText, type PhoneConfirmAnswer, type PhoneToConfirm } from '../src/confirm.js';
import { CODE_TITLE, codeText, codeWindowEnv } from '../src/confirm.js';
import { TrustStore } from '../src/stores.js';
import { FakePhone } from './helpers/phone.js';
import { sleep, startHarness, type Harness } from './helpers/harness.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
});

function box(answer: PhoneConfirmAnswer | (() => Promise<PhoneConfirmAnswer>)) {
  const shown: PhoneToConfirm[] = [];
  const ask = async (p: PhoneToConfirm): Promise<PhoneConfirmAnswer> => {
    shown.push(p);
    return typeof answer === 'function' ? answer() : answer;
  };
  return { shown, ask };
}
const until = async (fn: () => boolean, ms = 3000): Promise<void> => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timed out');
    await sleep(10);
  }
};
const trusted = (hh: Harness, id: string): boolean => new TrustStore(hh.home).list().some((p) => p.device_id === id && !p.revoked);

describe('the PC asks about a newly added phone', () => {
  it('Yes: shows the code computed from the key it received, then trusts the phone', async () => {
    const b = box('yes');
    h = await startHarness({ trustPhone: false, confirmPhone: b.ask });
    await until(() => trusted(h!, h!.phone.deviceId));
    expect(b.shown).toHaveLength(1);
    expect(b.shown[0]!.fingerprint.replace(/-/g, '')).toBe(h.phone.fingerprint.replace(/[- ]/g, ''));
    expect(b.shown[0]!.name).toBe('Pixel 9');
  });

  it('No: the phone stays untrusted and is not asked about again', async () => {
    const b = box('no');
    h = await startHarness({ trustPhone: false, confirmPhone: b.ask });
    await until(() => b.shown.length === 1);
    for (let i = 0; i < 5; i++) await h.daemon.syncNow();
    expect(b.shown).toHaveLength(1);
    expect(trusted(h, h.phone.deviceId)).toBe(false);
  });

  it('a box that is closed or times out trusts nothing, and comes back later, three times at most', async () => {
    let now = Date.now();
    const b = box('unanswered');
    h = await startHarness({ trustPhone: false, confirmPhone: b.ask, clock: () => now });
    await until(() => b.shown.length === 1);
    await h.daemon.syncNow();
    expect(b.shown).toHaveLength(1); // not straight away
    expect(trusted(h, h.phone.deviceId)).toBe(false);
    for (let i = 0; i < 5; i++) {
      now += 6 * 60_000;
      await h.daemon.syncNow();
      await sleep(30);
    }
    expect(b.shown).toHaveLength(3);
    expect(trusted(h, h.phone.deviceId)).toBe(false);
  });

  it('a phone that is already trusted is not asked about', async () => {
    const b = box('yes');
    h = await startHarness({ confirmPhone: b.ask });
    for (let i = 0; i < 3; i++) await h.daemon.syncNow();
    expect(b.shown).toHaveLength(0);
  });

  it('one box at a time, and a second phone gets its own question', async () => {
    let release: (a: PhoneConfirmAnswer) => void = () => {};
    const b = box(() => new Promise<PhoneConfirmAnswer>((r) => (release = r)));
    h = await startHarness({ trustPhone: false, confirmPhone: b.ask });
    await until(() => b.shown.length === 1);
    const second = await new FakePhone('Tablet').init();
    h.cloud.phones = [h.phone.listing(), second.listing()];
    for (let i = 0; i < 3; i++) await h.daemon.syncNow();
    expect(b.shown).toHaveLength(1); // the first box is still up
    release('no');
    await until(() => b.shown.length === 2);
    expect(b.shown[1]!.name).toBe('Tablet');
    release('yes');
    await until(() => trusted(h!, second.deviceId));
    expect(trusted(h, h.phone.deviceId)).toBe(false);
  });

  it('at most five questions per run, however many devices the server lists', async () => {
    const b = box('no');
    h = await startHarness({ trustPhone: false, confirmPhone: b.ask });
    const more = await Promise.all(Array.from({ length: 9 }, (_, i) => new FakePhone(`Extra ${i}`).init()));
    h.cloud.phones = [h.phone.listing(), ...more.map((p) => p.listing())];
    for (let i = 0; i < 4; i++) await h.daemon.syncNow();
    await sleep(100);
    expect(b.shown).toHaveLength(5);
  });

  it('a device the server marks revoked is not asked about', async () => {
    const b = box('yes');
    h = await startHarness({ trustPhone: false, confirmPhone: b.ask, paired: true });
    await until(() => b.shown.length === 1);
    const gone = await new FakePhone('Gone').init();
    h.cloud.phones = [h.phone.listing(), { ...gone.listing(), revoked: true }];
    for (let i = 0; i < 3; i++) await h.daemon.syncNow();
    expect(b.shown).toHaveLength(1);
  });

  it('the text names the device, shows the code and says when to press No', () => {
    const t = confirmText({ name: 'Android phone', fingerprint: '2705-bda7-4ce6-9b43-4f18' });
    expect(t).toContain('"Android phone"');
    expect(t).toContain('2705  bda7  4ce6  9b43  4f18');
    expect(t).toMatch(/Press Yes only if it shows exactly this code/);
    expect(t).toMatch(/Press No if the code is different, or if you did not just pair a device/);
  });
});

describe('the window that shows the code of this computer', () => {
  it('is told its title, its words naming the device, the code, and ten minutes', () => {
    expect(CODE_TITLE).toBe("DashLamp: this computer's code");
    expect(codeText('Pixel 9')).toBe('Compare this with the code on Pixel 9. If they match, press Yes on that device.');
    expect(codeWindowEnv('Pixel 9', 'aaaa-bbbb')).toEqual({
      DASHLAMP_CONFIRM_MODE: 'code',
      DASHLAMP_CONFIRM_TITLE: CODE_TITLE,
      DASHLAMP_CONFIRM_TEXT: codeText('Pixel 9'),
      DASHLAMP_CONFIRM_CODE: 'aaaa-bbbb',
      DASHLAMP_CONFIRM_SECONDS: '600',
    });
  });
});
