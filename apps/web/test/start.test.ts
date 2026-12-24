import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import jsQR from 'jsqr';
import { afterEach, describe, expect, it, vi } from 'vitest';
import manifest from '../src/app/manifest';
import { GET, POST } from '../src/app/app/share/route';
import { demoAddress, qrModules, signInAddress } from '../src/lib/qr';
import { forgetShared, sharedText, stashShared } from '../src/lib/shared-text';
import { pickChoice } from '../src/lib/start-choice';
import { followStart, statusTitle, UNREACHABLE_AFTER_MS, type FollowDeps, type StartState } from '../src/lib/start-flow';
import type { StartResponse } from '../src/data/wire';

const answer = (status: StartResponse['status'], more: Partial<StartResponse> = {}): StartResponse => ({ request_id: 'r', pc_device_id: 'p', status, reason: null, session_id: null, ...more });

/** A pretend clock: each sleep moves it on. */
function world(get: (ms: number) => StartResponse, withdraw: () => StartResponse = () => answer('withdrawn')) {
  let now = 0;
  const calls = { withdraw: 0 };
  const deps: FollowDeps = {
    get: async () => get(now),
    withdraw: async () => {
      calls.withdraw++;
      return withdraw();
    },
    sleep: async (ms) => void (now += ms),
    now: () => now,
  };
  const seen: StartState[] = [];
  return { seen, calls, run: () => followStart('r', deps, (s) => seen.push(s)), at: () => now };
}

describe('after Sign and start', () => {
  it('says sent, then started with the session', async () => {
    const w = world((ms) => (ms < 4000 ? answer('queued') : answer('started', { session_id: 's1' })));
    await w.run();
    expect(w.seen).toEqual([{ kind: 'sent', taken: false }, { kind: 'started', session_id: 's1' }]);
    expect(statusTitle(w.seen[0]!, 'Desk')).toBe('Sent to Desk');
    expect(statusTitle(w.seen[1]!, 'Desk')).toBe('Started on Desk');
  });

  it('after 30 seconds takes it back and says nothing was started', async () => {
    const w = world(() => answer('queued'));
    await w.run();
    expect(w.seen.at(-1)).toEqual({ kind: 'unreachable' });
    expect(w.calls.withdraw).toBe(1);
    expect(w.at()).toBeGreaterThanOrEqual(UNREACHABLE_AFTER_MS);
    expect(w.at()).toBeLessThan(UNREACHABLE_AFTER_MS + 2000);
    expect(statusTitle(w.seen.at(-1)!, 'Desk')).toBe('Desk is not reachable. Nothing was started.');
  });

  it('never says nothing was started once the computer has it', async () => {
    const w = world((ms) => (ms < 60_000 ? answer('taken') : answer('started', { session_id: 's2' })), () => answer('taken'));
    await w.run();
    expect(w.seen.map((s) => s.kind)).toEqual(['sent', 'sent', 'started']);
  });

  it('shows why a computer refused', async () => {
    const w = world(() => answer('refused', { reason: 'needs_tmux' }));
    await w.run();
    expect(statusTitle(w.seen.at(-1)!, 'Desk')).toBe('Refused: Starting sessions from another device is not set up on this computer yet (it needs tmux).');
  });

  it('gives up without claiming anything when no answer ever comes', async () => {
    const w = world(() => answer('taken'));
    await w.run();
    expect(w.seen.at(-1)).toEqual({ kind: 'no_answer' });
  });
});

describe('the remembered choice', () => {
  const computers = [
    { device_id: 'a', folders: [] },
    { device_id: 'b', folders: [{ id: '1' }, { id: '2' }] },
  ];
  it('is used while it still exists, else the first folder there is', () => {
    expect(pickChoice(computers, { pc: 'b', folder: '2' })).toEqual({ pc: 'b', folder: '2' });
    expect(pickChoice(computers, {})).toEqual({ pc: 'b', folder: '1' });
    expect(pickChoice(computers, { pc: 'gone', folder: '2' })).toEqual({ pc: 'b', folder: '2' });
    expect(pickChoice(computers, { pc: 'a' })).toEqual({ pc: 'a', folder: '' });
    expect(pickChoice([], {})).toEqual({ pc: '', folder: '' });
  });
});

describe('text shared into the app', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is kept on the device and taken out of the address', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', { sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) } });
    expect(stashShared('https://a.example/app/new#shared=Fix%20%26%20test')).toBe('https://a.example/app/new');
    expect(sharedText()).toBe('Fix & test');
    forgetShared();
    expect(sharedText()).toBe('');
    expect(stashShared('https://a.example/app/session/1#x')).toBe('https://a.example/app/session/1#x');
  });

  it('is declared to the device, and never reaches the server without the worker', async () => {
    const m = manifest();
    expect(m.shortcuts).toMatchObject([{ name: 'New session', url: '/app/new' }]);
    expect((m as { share_target?: unknown }).share_target).toMatchObject({ action: '/app/share', method: 'POST' });
    for (const r of [GET(), POST()]) expect([r.status, r.headers.get('location')]).toEqual([303, '/app/new']);
  });
});

/** Reads a code the way a camera would: from its picture. */
function decode(address: string): string | null {
  const modules = qrModules(address);
  const scale = 4;
  const side = modules.length * scale;
  const pixels = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const v = modules[Math.floor(y / scale)]![Math.floor(x / scale)] ? 0 : 255;
      pixels.set([v, v, v, 255], (y * side + x) * 4);
    }
  }
  return jsQR(pixels, side, side)?.data ?? null;
}

describe('the QR codes', () => {
  it('hold exactly the sign-in and demonstration addresses, and nothing else', () => {
    for (const origin of ['https://dashlamp.example', 'http://192.168.1.20:3210']) {
      expect(decode(signInAddress(origin))).toBe(`${origin}/sign-in`);
      expect(decode(demoAddress(origin))).toBe(`${origin}/demo`);
    }
  });

  it('are drawn only at computer widths', () => {
    const read = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), 'utf8');
    expect(read('lib/use-wide.ts')).toContain("matchMedia('(min-width: 1024px)')");
    expect(read('components/screens/devices/DevicesScreen.tsx')).toContain('{wide && origin ? <AddDeviceCard origin={origin} /> : null}');
    expect(read('components/ui/DemoQr.tsx')).toContain('if (!wide || !origin) return null;');
  });
});
