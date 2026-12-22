/**
 * Renaming a PC from the web app (PATCH /api/v1/me/devices/:id), and naming it while pairing
 * (POST /api/v1/me/pair/approve with `name`). The owner asked "why don't I get to choose the
 * name?": until then a PC was called whatever it sent when it paired.
 *
 * Only the owner's own live PCs can be renamed. Phones cannot (their names reach the PC's trust
 * window and the agent), and anything that is not the owner's live PC is "not found", so nobody
 * learns whether another account's id exists.
 */
import { generatePairingCode, generatePollSecret, sha256Hex, uuid } from '@dashlamp/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { harness, type Harness, type Pc } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await harness();
});

const rename = (user: string | undefined, id: string, body: unknown) =>
  h.call('PATCH', `/api/v1/me/devices/${id}`, { ...(user ? { as: { user } } : {}), body });

const storedName = async (id: string): Promise<string> =>
  (await h.sql<{ name: string }>('select name from public.devices where id = $1', [id]))[0]!.name;

const queuePcName = async (user: string, id: string): Promise<string | undefined> =>
  (await h.call('GET', '/api/v1/me/queue', { as: { user } })).body.pcs.find((p: { device_id: string }) => p.device_id === id)?.name;

const dbMark = async (user: string): Promise<number> =>
  Number((await h.sql<{ mark: string }>('select mark from public.account_marks where owner_id = $1', [user]))[0]?.mark ?? 0);

async function personWithPc(name: string): Promise<{ user: string; pc: Pc }> {
  const user = await h.user(name);
  return { user, pc: await h.pairPc(user) };
}

describe('renaming a PC', () => {
  it('works, trims the ends, and the queue shows the new name', async () => {
    const { user, pc } = await personWithPc('rena');
    expect(await queuePcName(user, pc.pcId)).toBe('Desk PC');
    const res = await rename(user, pc.pcId, { name: '  Workshop laptop  ' });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ ok: true, device_id: pc.pcId, name: 'Workshop laptop' });
    expect(await queuePcName(user, pc.pcId)).toBe('Workshop laptop');
    expect(await storedName(pc.pcId)).toBe('Workshop laptop');
  });

  it('moves the change counter, so open pages read again; the same name again does not', async () => {
    const { user, pc } = await personWithPc('marky');
    const before = await dbMark(user);
    expect((await rename(user, pc.pcId, { name: 'Studio PC' })).status).toBe(200);
    const after = await dbMark(user);
    expect(after).toBeGreaterThan(before);
    expect((await rename(user, pc.pcId, { name: 'Studio PC' })).status).toBe(200);
    expect(await dbMark(user)).toBe(after);
  });

  it('does not need a recent sign-in: a name grants nothing', async () => {
    const { user, pc } = await personWithPc('stale');
    const res = await h.call('PATCH', `/api/v1/me/devices/${pc.pcId}`, { as: { user, authenticatedAt: h.now() - 601 }, body: { name: 'Old sign-in PC' } });
    expect(res.status, res.text).toBe(200);
    expect(await storedName(pc.pcId)).toBe('Old sign-in PC');
  });

  it("another account cannot rename it: 404 as for an unknown id, and the name is unchanged", async () => {
    const { pc } = await personWithPc('owner1');
    const intruder = await h.user('intruder1');
    const res = await rename(intruder, pc.pcId, { name: 'Taken over' });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ ok: false, errorCode: 'device_not_found' });
    // Exactly what an id that exists nowhere gets.
    const unknown = await rename(intruder, uuid(), { name: 'Taken over' });
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual(res.body);
    expect(await storedName(pc.pcId)).toBe('Desk PC');
  });

  it('a phone cannot be renamed here: 404, and its name is unchanged', async () => {
    const user = await h.user('phoney');
    const phone = await h.pairPhone(user, 'Pixel 3');
    const res = await rename(user, phone.deviceId, { name: 'Trusted device' });
    expect(res.status).toBe(404);
    expect(res.body.errorCode).toBe('device_not_found');
    expect(await storedName(phone.deviceId)).toBe('Pixel 3');
  });

  it('a revoked PC cannot be renamed: 404, and its name is unchanged', async () => {
    const { user, pc } = await personWithPc('revokee');
    expect((await h.call('DELETE', `/api/v1/me/devices/${pc.pcId}`, { as: { user } })).status).toBe(200);
    const res = await rename(user, pc.pcId, { name: 'Back from the dead' });
    expect(res.status).toBe(404);
    expect(res.body.errorCode).toBe('device_not_found');
    expect(await storedName(pc.pcId)).toBe('Desk PC');
  });

  it('a malformed id is a 404 too, never a 500', async () => {
    const user = await h.user('malformed');
    for (const id of ['not-an-id', encodeURIComponent("1' or '1'='1"), uuid().toUpperCase()]) {
      const res = await rename(user, id, { name: 'Anything' });
      expect(res.status, id).toBe(404);
    }
  });

  it('refuses names the pairing step would refuse, with a 400 that says why, and keeps the old name', async () => {
    const { user, pc } = await personWithPc('picky');
    const cases: Array<[string, unknown, string]> = [
      ['empty', { name: '' }, 'invalid_field'],
      ['only spaces', { name: '   ' }, 'invalid_field'],
      ['61 characters', { name: 'x'.repeat(61) }, 'field_too_long'],
      ['a number', { name: 42 }, 'invalid_field'],
      ['null', { name: null }, 'invalid_field'],
      ['missing', {}, 'invalid_field'],
      ['a line break', { name: 'Desk\nPC' }, 'invalid_characters'],
      ['a text-direction override', { name: 'Desk\u202EPC' }, 'invalid_characters'],
      ['an unknown field', { name: 'Fine', platform: 'linux' }, 'unknown_field'],
      ['not an object', ['Desk PC'], 'invalid_body'],
    ];
    for (const [what, body, code] of cases) {
      const res = await rename(user, pc.pcId, body);
      expect(res.status, what).toBe(400);
      expect(res.body.errorCode, what).toBe(code);
      expect(res.body.message, what).toBeTypeOf('string');
    }
    expect((await rename(user, pc.pcId, { name: '' })).body.message).toBe('Field "name" must not be empty.');
    expect(await storedName(pc.pcId)).toBe('Desk PC');
    // The longest allowed name is fine.
    expect((await rename(user, pc.pcId, { name: 'y'.repeat(60) })).status).toBe(200);
  });

  it('needs a signed-in person: signed out, or with a PC token, is 401', async () => {
    const { pc } = await personWithPc('nobody');
    const res = await rename(undefined, pc.pcId, { name: 'Anonymous' });
    expect(res.status).toBe(401);
    expect(res.body.errorCode).toBe('not_signed_in');
    const withToken = await h.call('PATCH', `/api/v1/me/devices/${pc.pcId}`, { as: { token: pc.token }, body: { name: 'Self-named' } });
    expect(withToken.status).toBe(401);
    expect(await storedName(pc.pcId)).toBe('Desk PC');
  });

  it('the PC is told nothing new: its sync answer has the same fields and no name', async () => {
    const { user, pc } = await personWithPc('quietpc');
    const before = await h.sync(pc);
    await rename(user, pc.pcId, { name: 'Renamed quietly' });
    const after = await h.sync(pc);
    expect(Object.keys(after.body).sort()).toEqual(Object.keys(before.body).sort());
    expect(after.text).not.toContain('Renamed quietly');
  });
});

describe('naming the PC while pairing', () => {
  async function startPairing(name = 'DESKTOP-7Q2LMK') {
    const code = generatePairingCode();
    const pollSecret = generatePollSecret();
    const res = await h.call('POST', '/api/v1/pair/start', {
      body: { name, platform: 'win32', code_hash: await sha256Hex(code), poll_hash: await sha256Hex(pollSecret) },
      address: `pc-${uuid()}`,
    });
    expect(res.status).toBe(201);
    return { code, pollSecret };
  }
  const approve = (user: string, body: Record<string, unknown>) => h.call('POST', '/api/v1/me/pair/approve', { as: { user }, body });
  const claim = (pollSecret: string) => h.call('POST', '/api/v1/pair/claim', { body: { poll_secret: pollSecret }, address: `pc-${uuid()}` });

  it("the approved PC carries the chosen name, trimmed; the lookup still shows the PC's own", async () => {
    const user = await h.user('namer');
    const { code, pollSecret } = await startPairing();
    const lookup = await approve(user, { code, name: 'Ignored at lookup' });
    expect(lookup.status).toBe(200);
    expect(lookup.body.pairing.name).toBe('DESKTOP-7Q2LMK');
    const approved = await approve(user, { code, confirm: true, name: '  Kitchen PC ' });
    expect(approved.status, approved.text).toBe(201);
    expect(approved.body).toMatchObject({ step: 'approved', name: 'Kitchen PC', platform: 'win32' });
    expect(await queuePcName(user, approved.body.pc_device_id)).toBe('Kitchen PC');
    // The PC still collects its token as usual.
    const claimed = await claim(pollSecret);
    expect(claimed.body).toMatchObject({ status: 'approved', pc_device_id: approved.body.pc_device_id });
  });

  it("without a name, the PC keeps the name it proposed", async () => {
    const user = await h.user('keeper');
    const { code } = await startPairing('Office PC');
    const approved = await approve(user, { code, confirm: true });
    expect(approved.status).toBe(201);
    expect(approved.body.name).toBe('Office PC');
    expect(await queuePcName(user, approved.body.pc_device_id)).toBe('Office PC');
  });

  it('a name the PC itself could not send is refused (400) and nothing is created; the code still works', async () => {
    const user = await h.user('badnamer');
    const { code } = await startPairing();
    for (const name of ['', '   ', 'x'.repeat(61), 'Desk\u202EPC', 7]) {
      const res = await approve(user, { code, confirm: true, name });
      expect(res.status, JSON.stringify(name)).toBe(400);
    }
    const devices = await h.sql<{ n: number }>("select count(*)::int as n from public.devices where owner_id = 'badnamer'");
    expect(devices[0]!.n).toBe(0);
    expect((await approve(user, { code, confirm: true, name: 'Good name' })).status).toBe(201);
  });
});
