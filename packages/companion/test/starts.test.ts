/**
 * Starting a session from a device, against a real daemon and a stand-in server. The launcher is a
 * stand-in too: nothing here opens a window.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  LOCK_PURPOSE,
  signCanonical,
  unlockChallenge,
  END_PURPOSE,
  folderListContext,
  SHOW_CODE_PURPOSE,
  signEnd,
  signShowCode,
  signStart,
  START_PURPOSE,
  uuid,
  type SignedStart,
  type StartEnvelope,
} from '@dashlamp/core';
import { SoftPasskey } from '../../core/test/passkey.js';
import { addFolder, loadFolders } from '../src/folders.js';
import type { LaunchRequest, SessionLauncher } from '../src/launcher.js';
import { cleanupTemps, hookRequest, sleep, startHarness, tempDir, waitFor, type Harness, type HarnessOptions } from './helpers/harness.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
});
afterAll(cleanupTemps);

const now = (): number => Math.floor(Date.now() / 1000);
const projectDir = (name = 'garden'): string => {
  const d = path.join(fs.realpathSync.native(tempDir()), name);
  fs.mkdirSync(d);
  return d;
};

class FakeLauncher implements SessionLauncher {
  launches: LaunchRequest[] = [];
  refuse: 'needs_tmux' | null = null;
  fail = false;
  dead = new Set<number>();
  unavailable() {
    return this.refuse;
  }
  async launch(r: LaunchRequest) {
    if (this.fail) throw new Error('did not open');
    this.launches.push(r);
    return { pid: 1000 + this.launches.length, started: `at-${this.launches.length}` };
  }
  /** What the system now says each pid's start time is, when it differs from what was recorded. */
  reused = new Map<number, string>();
  ended: number[] = [];
  async end(pid: number, started: string) {
    if (this.dead.has(pid) || (this.reused.get(pid) ?? `at-${pid - 1000}`) !== started) return 'not_ours' as const;
    this.ended.push(pid);
    this.dead.add(pid);
    return 'ended' as const;
  }
  alive(pid: number) {
    return !this.dead.has(pid);
  }
}

async function setup(opts: HarnessOptions = {}) {
  const launcher = new FakeLauncher();
  const notes: [string, string][] = [];
  h = await startHarness({ launcher, notify: (t, m) => notes.push([t, m]), ...opts });
  const folder = projectDir();
  const added = addFolder(h.home, folder);
  if (!added.ok) throw new Error(added.message);
  return { h, launcher, notes, folder, folderId: added.folder.id };
}

function envelope(folderId: string, o: Partial<StartEnvelope> = {}): StartEnvelope {
  return {
    purpose: START_PURPOSE,
    v: 1,
    request_id: uuid(),
    device_id: h!.phone.deviceId,
    pc_device_id: h!.cloud.pcDeviceId,
    folder_id: folderId,
    text: 'Plan the spring planting.',
    issued_at: now() - 1,
    expires_at: now() + 200,
    ...o,
  };
}

const sign = (e: StartEnvelope): Promise<SignedStart> => signStart(e, h!.phone.signingKey);

/** Hands the PC a start and returns its answer. */
async function deliver(signed: SignedStart) {
  const before = h!.cloud.startAcks.length;
  h!.cloud.startRequests.push(signed);
  void h!.daemon.syncNow();
  const ack = await waitFor(() => h!.cloud.startAcks.slice(before).find((a) => a.request_id === signed.start.request_id), 8000, 'start ack');
  return ack;
}

describe('a start from a trusted device', () => {
  it('opens a session in the offered folder, lists it, and says so', async () => {
    const t = await setup();
    const signed = await sign(envelope(t.folderId, { text: 'Plan the spring planting.\nBeans first.' }));
    const ack = await deliver(signed);
    expect(ack).toMatchObject({ result: 'started' });
    expect(t.launcher.launches).toHaveLength(1);
    const launch = t.launcher.launches[0]!;
    expect(launch.folder).toBe(t.folder);
    expect(launch.title).toBe(`DashLamp: started from ${h!.phone.name}`);
    expect(launch.text).toMatch(new RegExp(`^Message from ${h!.phone.name} \\(signed on that device, checked on [^)]+\\):\\nPlan the spring planting\\.\\nBeans first\\.$`));
    expect(t.notes).toHaveLength(1);
    const listed = await waitFor(() => h!.cloud.lastSync?.sessions.find((s) => s.session_id === ack.session_id), 8000, 'listed');
    expect(listed).toMatchObject({ status: 'WORKING', title: 'Plan the spring planting.' });
    const log = fs.readFileSync(path.join(h!.home, 'companion.log'), 'utf8');
    expect(log).toContain('session_started');
    expect(log).not.toContain('spring planting');
  });

  it('its first prompt is not taken for work at the desk, and shows the words', async () => {
    const t = await setup();
    h!.daemon.setAway(true);
    const ack = await deliver(await sign(envelope(t.folderId)));
    const launch = t.launcher.launches[0]!;
    for (const event of ['SessionStart', 'UserPromptSubmit'] as const) {
      await hookRequest(h!.pipe, {
        t: 'hook',
        adapter: 'claude-code',
        event,
        payload: { session_id: launch.sessionId, cwd: t.folder, hook_event_name: event, source: 'startup', prompt: launch.text },
      } as never).result;
    }
    expect(h!.daemon.isAway()).toBe(true);
    void h!.daemon.syncNow();
    const s = await waitFor(() => h!.cloud.lastSync?.sessions.find((x) => x.session_id === ack.session_id), 8000, 'listed');
    expect(s.current_task).toBe('Plan the spring planting.');
    expect(h!.cloud.lastSync!.sessions).toHaveLength(1);
  });

  it('the same start handed over again starts nothing and gets the same answer', async () => {
    const t = await setup();
    const signed = await sign(envelope(t.folderId));
    const first = await deliver(signed);
    const again = await deliver(signed);
    expect(again).toEqual(first);
    expect(t.launcher.launches).toHaveLength(1);
  });
});

describe('a start that must not happen', () => {
  async function refused(signed: SignedStart, reason: string, launcher: FakeLauncher) {
    expect(await deliver(signed)).toEqual({ request_id: signed.start.request_id, result: 'refused', reason });
    expect(launcher.launches).toHaveLength(0);
  }

  it('forged, expired, for another PC, unknown folder, untrusted device', async () => {
    const t = await setup();
    const good = await sign(envelope(t.folderId));
    await refused({ ...good, start: { ...good.start, text: 'Something else.' } }, 'bad_signature', t.launcher);
    await refused(await sign(envelope(t.folderId, { issued_at: now() - 900, expires_at: now() - 700 })), 'expired', t.launcher);
    await refused(await sign(envelope(t.folderId, { pc_device_id: uuid() })), 'wrong_pc', t.launcher);
    await refused(await sign(envelope(uuid())), 'unknown_folder', t.launcher);
    await refused(await sign(envelope(t.folderId, { device_id: uuid() })), 'unknown_device', t.launcher);
    expect(h!.cloud.lastSync!.sessions).toHaveLength(0);
  });

  it('a folder that has moved or now leads elsewhere', async () => {
    const t = await setup();
    const elsewhere = projectDir('other');
    fs.rmdirSync(t.folder);
    await refused(await sign(envelope(t.folderId)), 'folder_changed', t.launcher);
    fs.symlinkSync(elsewhere, t.folder, 'junction');
    await refused(await sign(envelope(t.folderId)), 'folder_changed', t.launcher);
  });

  it('a PC with no launcher, one that cannot launch, and a launch that fails', async () => {
    const t = await setup();
    t.launcher.refuse = 'needs_tmux';
    await refused(await sign(envelope(t.folderId)), 'needs_tmux', t.launcher);
    t.launcher.refuse = null;
    t.launcher.fail = true;
    await refused(await sign(envelope(t.folderId)), 'launch_failed', t.launcher);
    await h!.stop();
    h = await startHarness({});
    const added = addFolder(h.home, projectDir());
    if (!added.ok) throw new Error(added.message);
    await refused(await sign(envelope(added.folder.id)), 'not_set_up', t.launcher);
  });

  it('a seventh start within the hour, and a sixth open session', async () => {
    let clock = Date.now();
    const t = await setup({ clock: () => clock });
    for (let i = 0; i < 5; i++) expect((await deliver(await sign(envelope(t.folderId)))).result).toBe('started');
    expect(await deliver(await sign(envelope(t.folderId)))).toMatchObject({ result: 'refused', reason: 'open_limit' });
    t.launcher.dead.add(1001);
    t.launcher.dead.add(1002);
    expect((await deliver(await sign(envelope(t.folderId)))).result).toBe('started');
    expect(await deliver(await sign(envelope(t.folderId)))).toMatchObject({ result: 'refused', reason: 'hourly_limit' });
    expect(t.launcher.launches).toHaveLength(6);
    // Those whose program ended without ever reporting are finished.
    await waitFor(() => h!.daemon.status().sessions && JSON.stringify(h!.daemon.status()).includes('DONE'), 8000, 'done');
    clock += 1000;
  });
});

describe('the offered folders', () => {
  it('are sent sealed for the trusted device, and taken down when the last is removed', async () => {
    h = await startHarness({ trustPhone: true });
    await h.phone.makeReadingKey();
    h.cloud.phones = [h.phone.listing()];
    const folder = projectDir('orchard');
    const added = addFolder(h.home, folder);
    if (!added.ok) throw new Error(added.message);
    void h.daemon.syncNow();
    const sealed = await waitFor(() => h!.cloud.folderUploads.find((x) => x !== null), 8000, 'folder upload');
    const wire = JSON.stringify(sealed);
    expect(wire).not.toContain('orchard');
    expect(wire).not.toContain(JSON.stringify(folder).slice(1, -1));
    const { openSealed } = await import('@dashlamp/core');
    const text = await openSealed(sealed as never, h.phone.deviceId, h.phone.reading!.privateKey, folderListContext({ pc_device_id: h.cloud.pcDeviceId }));
    expect(JSON.parse(text as string)).toEqual({ v: 1, folders: [{ id: added.folder.id, label: 'orchard' }] });
    fs.writeFileSync(path.join(h.home, 'folders.json'), JSON.stringify({ v: 1, folders: [] }));
    await waitFor(() => h!.cloud.folderUploads.at(-1) === null, 8000, 'taken down');
    expect(loadFolders(h.home)).toEqual([]);
  });

  it('nothing the server sends changes the list', async () => {
    const t = await setup();
    h!.cloud.mutateSync = (b) => ({ ...b, folders: [{ id: uuid(), path: 'C:\\', label: 'x' }], offered_folders: ['/'] });
    await h!.daemon.syncNow();
    await sleep(50);
    expect(loadFolders(h!.home).map((f) => f.path)).toEqual([t.folder]);
  });
});

describe('with "nothing is shared while I am at the desk", and someone at the desk', () => {
  const atDesk = () => setup({ config: { share_at_desk: false }, counter: true, watch: { idleMs: 60, steadyMs: 60, setupMs: 60, lookingMs: 30 } });

  it('still sends the folder list, and still collects and answers a start, saying nothing about the desk', { timeout: 20_000 }, async () => {
    const t = await atDesk();
    // The phone can read sealed things, and the PC hears of that from the same quiet call.
    await h!.phone.makeReadingKey();
    h!.cloud.phones = [h!.phone.listing()];
    h!.cloud.bump();
    await waitFor(() => h!.cloud.folderUploads.at(-1), 8000, 'folder list');
    const signed = await sign(envelope(t.folderId));
    h!.cloud.startRequests.push(signed);
    h!.cloud.bump();
    const ack = await waitFor(() => h!.cloud.startAcks.find((a) => a.request_id === signed.start.request_id), 8000, 'start ack');
    expect(ack).toMatchObject({ result: 'started' });
    expect(t.launcher.launches).toHaveLength(1);
    await sleep(200);
    expect(h!.cloud.syncs).toHaveLength(0);
    // What goes up about sessions is the one that was started from the device, and nothing else.
    for (const call of h!.cloud.startCalls as { sessions?: unknown[] }[]) {
      expect(Object.keys(call).filter((k) => !['start_acks', 'sessions', 'waits', 'acks'].includes(k))).toEqual([]);
      expect(call.sessions?.length ?? 0).toBeLessThanOrEqual(1);
    }
  });

  it('a session started from a device is listed even though nothing else is shared at the desk', { timeout: 20_000 }, async () => {
    const t = await atDesk();
    // A session begun at the desk: it follows the setting and must not be listed.
    await hookRequest(h!.pipe, { t: 'hook', adapter: 'claude-code', event: 'SessionStart', payload: { session_id: 'desk-only', cwd: t.folder, hook_event_name: 'SessionStart', source: 'startup' } } as never).result;
    await h!.phone.makeReadingKey();
    h!.cloud.phones = [h!.phone.listing()];
    const signed = await sign(envelope(t.folderId));
    h!.cloud.startRequests.push(signed);
    h!.cloud.bump();
    const ack = await waitFor(() => h!.cloud.startAcks.find((a) => a.request_id === signed.start.request_id), 8000, 'start ack');
    const listed = await waitFor(
      () => (h!.cloud.startCalls as { sessions?: { session_id: string; title: string }[] }[]).find((c) => c.sessions?.length),
      8000,
      'the device-started session to be listed',
    );
    expect(listed.sessions!.map((x) => x.session_id)).toEqual([ack.session_id]);
    expect(listed.sessions![0]!.title).toBe('Plan the spring planting.');
    expect(h!.cloud.syncs).toHaveLength(0);
  });

  it('a device removed on the site cannot start anything there either', async () => {
    const t = await atDesk();
    const signed = await sign(envelope(t.folderId));
    h!.cloud.phones = [{ ...h!.phone.listing(), revoked: true }];
    h!.cloud.startRequests.push(signed);
    h!.cloud.bump();
    const ack = await waitFor(() => h!.cloud.startAcks.find((a) => a.request_id === signed.start.request_id), 8000, 'start ack');
    expect(ack).toMatchObject({ result: 'refused', reason: 'revoked_device' });
    expect(t.launcher.launches).toHaveLength(0);
  });
});

const askBase = () => ({ v: 1 as const, request_id: uuid(), device_id: h!.phone.deviceId, pc_device_id: h!.cloud.pcDeviceId, issued_at: now() - 1 });
const endOf = (sessionId: string, o: object = {}) => signEnd({ ...askBase(), purpose: END_PURPOSE, session_id: sessionId, expires_at: now() + 200, ...o }, h!.phone.signingKey);
const codeAsk = () => signShowCode({ ...askBase(), purpose: SHOW_CODE_PURPOSE, expires_at: now() + 100 }, h!.phone.signingKey);

async function ask(signed: { end?: { request_id: string }; show_code?: { request_id: string } }) {
  const id = (signed.end ?? signed.show_code)!.request_id;
  const before = h!.cloud.askAcks.length;
  h!.cloud.askRequests.push(signed);
  void h!.daemon.syncNow();
  return waitFor(() => h!.cloud.askAcks.slice(before).find((a) => a.request_id === id), 8000, 'ask ack');
}
const listedNow = (sessionId: string) => h!.cloud.lastSync?.sessions.find((s) => s.session_id === sessionId);

describe('ending a session that was started from a device', () => {
  async function started() {
    const t = await setup();
    const ack = await deliver(await sign(envelope(t.folderId)));
    const sessionId = ack.session_id!;
    await waitFor(() => listedNow(sessionId)?.can_end, 8000, 'listed as endable');
    return { ...t, sessionId };
  }

  it('ends the process this PC launched, and the session is finished', async () => {
    const t = await started();
    const signed = await endOf(t.sessionId);
    expect(await ask(signed)).toEqual({ request_id: signed.end.request_id, result: 'done' });
    expect(t.launcher.ended).toEqual([1001]);
    await waitFor(() => listedNow(t.sessionId)?.status === 'DONE', 8000, 'done');
    expect(listedNow(t.sessionId)!.can_end).toBeUndefined();
    // Handed over again: the same answer, and nothing more is ended.
    expect((await ask(signed)).result).toBe('done');
    expect(t.launcher.ended).toEqual([1001]);
  });

  it('forged, expired, for another PC or from an untrusted device: it keeps running', async () => {
    const t = await started();
    const good = await endOf(t.sessionId);
    expect((await ask({ ...good, end: { ...good.end, request_id: uuid() } } as never)).reason).toBe('bad_signature');
    expect((await ask(await endOf(t.sessionId, { issued_at: now() - 900, expires_at: now() - 700 }))).reason).toBe('expired');
    expect((await ask(await endOf(t.sessionId, { pc_device_id: uuid() }))).reason).toBe('wrong_pc');
    expect((await ask(await endOf(t.sessionId, { device_id: uuid() }))).reason).toBe('unknown_device');
    expect(t.launcher.ended).toEqual([]);
    expect(listedNow(t.sessionId)!.status).toBe('WORKING');
  });

  it('a request already used, by a PC program started again, is refused as seen', async () => {
    const t = await started();
    const signed = await endOf(uuid());
    expect((await ask(signed)).reason).toBe('not_ours');
    const { Asks } = await import('../src/asks.js');
    const { ReplayCache, TrustStore } = await import('../src/stores.js');
    const acks: { reason?: string }[] = [];
    const fresh = new Asks({
      trust: new TrustStore(h!.home),
      replay: new ReplayCache(h!.home),
      log: { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
      now: () => now(),
      pcId: () => h!.cloud.pcDeviceId,
      end: async () => 'ended',
      showCode: async () => true,
      queueAck: (a) => acks.push(a),
    });
    await fresh.handle([signed]);
    expect(acks.map((a) => a.reason)).toEqual(['replayed']);
    expect(t.launcher.ended).toEqual([]);
  });

  it('a session not started from a device, or whose process is no longer that process, is left alone', async () => {
    const t = await started();
    await hookRequest(h!.pipe, { t: 'hook', adapter: 'claude-code', event: 'SessionStart', payload: { session_id: 'desk-one', cwd: t.folder, hook_event_name: 'SessionStart', source: 'startup' } } as never).result;
    h!.daemon.setAway(true);
    const desk = await waitFor(() => h!.cloud.lastSync?.sessions.find((s) => s.session_id !== t.sessionId), 8000, 'desk session');
    expect(desk.can_end).toBeUndefined();
    expect((await ask(await endOf(desk.session_id))).reason).toBe('not_ours');
    t.launcher.reused.set(1001, 'someone-else');
    expect((await ask(await endOf(t.sessionId))).reason).toBe('not_ours');
    expect(t.launcher.ended).toEqual([]);
    expect(listedNow(t.sessionId)!.status).toBe('WORKING');
  });
});

describe('a device asking for the code of this PC on its screen', () => {
  it('opens one window with the code, and no second one for two minutes', async () => {
    const shown: [string, string][] = [];
    const t = await setup({ showCode: async (device, code) => (shown.push([device, code]), true) });
    expect((await ask(await codeAsk())).result).toBe('done');
    expect((await ask(await codeAsk())).reason).toBe('too_soon');
    const good = await codeAsk();
    expect((await ask({ ...good, show_code: { ...good.show_code, request_id: uuid() } } as never)).reason).toBe('bad_signature');
    expect(shown).toHaveLength(1);
    expect(shown[0]![0]).toBe(t.h.phone.name);
    expect(shown[0]![1]).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){4}$/i);
    // One line for the window that opened and one for each refusal: the device's id, never its name.
    // An unproven refusal is deliberately not remembered, so a request the server hands out again before
    // the answer reaches it is refused and logged again: repeats of that line are not counted.
    const log = fs.readFileSync(path.join(t.h.home, 'companion.log'), 'utf8');
    const lines = log.split('\n').filter((l) => l.includes('code_window_')).map((l) => JSON.parse(l) as { event: string; device_id: string; reason?: string });
    const once = lines.filter((l, i) => l.reason !== 'bad_signature' || lines.findIndex((x) => x.reason === l.reason) === i);
    expect(once.map((l) => [l.event, l.reason ?? null])).toEqual([
      ['code_window_shown', null],
      ['code_window_refused', 'too_soon'],
      ['code_window_refused', 'bad_signature'],
    ]);
    expect(new Set(lines.map((l) => l.device_id))).toEqual(new Set([t.h.phone.deviceId]));
    expect(log).not.toContain(t.h.phone.name);
  });

  it('says so where there is no window to show', async () => {
    await setup();
    expect((await ask(await codeAsk())).reason).toBe('no_window');
  });
});

describe('a start or an end from a device with the lock on', () => {
  async function lock() {
    const t = await setup();
    const passkey = await SoftPasskey.make();
    const statement = { purpose: LOCK_PURPOSE, v: 1 as const, device_id: h!.phone.deviceId, ...passkey.key(), issued_at: now() - 100 };
    h!.cloud.phones = [{ ...h!.phone.listing(), lock: { lock: statement, signature: await signCanonical(canonicalJson(statement), h!.phone.signingKey) } }];
    await h!.daemon.syncNow();
    const unlock = async (issued_at: number) => ({ nonce: 'bm9uY2U', issued_at, assertion: await passkey.get(await unlockChallenge({ device_id: h!.phone.deviceId, nonce: 'bm9uY2U', issued_at })) });
    return { ...t, unlock };
  }

  it('starts only with an unlock from the last 12 hours', async () => {
    const t = await lock();
    expect(await deliver(await sign(envelope(t.folderId)))).toMatchObject({ result: 'refused', reason: 'not_unlocked' });
    const old = { ...(await sign(envelope(t.folderId))), proof: { unlock: await t.unlock(now() - 13 * 3600) } };
    expect(await deliver(old)).toMatchObject({ result: 'refused', reason: 'not_unlocked' });
    expect(t.launcher.launches).toHaveLength(0);
    const fresh = { ...(await sign(envelope(t.folderId))), proof: { unlock: await t.unlock(now() - 60) } };
    expect(await deliver(fresh)).toMatchObject({ result: 'started' });
  });
});
