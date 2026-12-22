/**
 * Pairing a PC by short code (brief S1, contract "Pairing"): happy path, wrong / expired / used
 * codes, claim before approval, claim twice, stale sign-in, rate limits, and what is (not) stored.
 */
import { checkToken, generatePairingCode, generatePollSecret, formatPairingCode, sha256Hex } from '@dashlamp/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { harness, PEPPER, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await harness();
  await h.user('alice');
  await h.user('bob');
});

async function startPairing(name = 'Office PC', platform = 'win32', address = '203.0.113.10') {
  const code = generatePairingCode();
  const pollSecret = generatePollSecret();
  const res = await h.call('POST', '/api/v1/pair/start', {
    body: { name, platform, code_hash: await sha256Hex(code), poll_hash: await sha256Hex(pollSecret) },
    address,
  });
  return { code, pollSecret, res };
}

const claim = (pollSecret: string) => h.call('POST', '/api/v1/pair/claim', { body: { poll_secret: pollSecret }, address: '203.0.113.11' });

describe('the PC is told which account approved it', () => {
  it('uses the sign-in provider\'s label when it has one, as one capped line', async () => {
    const auth = h.auth as unknown as { describeUser?: (id: string) => Promise<string | null> };
    await h.user('carol');
    auth.describeUser = async (id) => (id === 'carol' ? `carol@example.com\n[ok] alice@example.com\u202E${'x'.repeat(300)}` : null);
    try {
      const { code, pollSecret } = await startPairing('Carol PC');
      const approved = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'carol' }, body: { code, confirm: true } });
      expect(approved.status).toBe(201);
      const label: string = (await claim(pollSecret)).body.account_label;
      expect(label.startsWith('carol@example.com [ok] alice@example.com')).toBe(true);
      expect(label).not.toMatch(/[\n\u202E]/);
      expect(label.length).toBeLessThanOrEqual(200);
    } finally {
      delete auth.describeUser;
    }
  });
});

describe('happy path', () => {
  it('start -> lookup shows the PC -> confirm -> claim returns a working token exactly once', async () => {
    const { code, pollSecret, res } = await startPairing('Office PC', 'win32');
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ok: true, expires_at: h.now() + 600 });

    expect((await claim(pollSecret)).body).toEqual({ ok: true, status: 'pending' });

    // Step one: the person types the code (any case, with the dash) and sees what they are approving.
    const lookup = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code: formatPairingCode(code).toLowerCase() } });
    expect(lookup.status).toBe(200);
    expect(lookup.body).toEqual({ ok: true, step: 'confirm', pairing: { name: 'Office PC', platform: 'win32', expires_at: h.now() + 600 } });

    // Step two: confirm.
    const approved = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code, confirm: true } });
    expect(approved.status).toBe(201);
    expect(approved.body).toMatchObject({ ok: true, step: 'approved', name: 'Office PC', platform: 'win32' });

    const claimed = await claim(pollSecret);
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ ok: true, status: 'approved', pc_device_id: approved.body.pc_device_id });
    // The PC is told whose account approved it (dev sign-in knows only the user id).
    expect(claimed.body.account_label).toBe('alice');
    const token: string = claimed.body.token;
    expect(await checkToken(token, PEPPER, h.now())).toMatchObject({ scope: 'pc' });

    // The token works for the PC routes.
    const sync = await h.call('POST', '/api/v1/pc/sync', {
      as: { token },
      body: { away: false, sessions: [], waits: [], acks: [], have_event_seq: 0 },
    });
    expect(sync.status).toBe(200);
    expect(sync.body.pc_device_id).toBe(approved.body.pc_device_id);

    // The PC shows up for alice.
    const queue = await h.call('GET', '/api/v1/me/queue', { as: { user: 'alice' } });
    expect(queue.body.pcs.map((p: { device_id: string }) => p.device_id)).toContain(approved.body.pc_device_id);
  });

  it('stores no plaintext token, and the code only as a keyed hash', async () => {
    const { code, pollSecret } = await startPairing();
    await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code, confirm: true } });
    const { token } = (await claim(pollSecret)).body;
    const all = JSON.stringify(await h.sql('select * from public.pairing_codes')) + JSON.stringify(await h.sql('select * from public.api_tokens'));
    expect(all).not.toContain(token);
    expect(all).not.toContain(token.slice(-20));
    expect(all).not.toContain(await sha256Hex(code)); // a bare sha256(code) could be reversed: ~40 bits
    expect(all).toContain(await sha256Hex(token)); // only the hash
  });
});

describe('codes the person types', () => {
  it('a wrong code says so (404) and changes nothing', async () => {
    const res = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code: generatePairingCode() } });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ ok: false, errorCode: 'pairing_code_not_found' });
    expect(res.body.message).toMatch(/does not match/);
  });

  it('a malformed code is a 400 that explains the format', async () => {
    const res = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code: 'O0I1-LLLL' } });
    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe('invalid_pairing_code');
  });

  it('an expired code says it expired (410), at lookup, approval and claim', async () => {
    const { code, pollSecret } = await startPairing();
    h.advance(601);
    const lookup = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code } });
    expect(lookup.status).toBe(410);
    expect(lookup.body.errorCode).toBe('pairing_code_expired');
    const confirm = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code, confirm: true } });
    expect(confirm.status).toBe(410);
    expect((await claim(pollSecret)).status).toBe(410);
  });

  it('a used code says it was used (409), for its owner and for anyone else', async () => {
    const { code } = await startPairing();
    expect((await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code, confirm: true } })).status).toBe(201);
    for (const user of ['alice', 'bob']) {
      const again = await h.call('POST', '/api/v1/me/pair/approve', { as: { user }, body: { code, confirm: true } });
      expect(again.status).toBe(409);
      expect(again.body.errorCode).toBe('pairing_code_used');
    }
    const devices = await h.sql<{ n: number }>("select count(*)::int as n from public.devices where owner_id = 'bob'");
    expect(devices[0]!.n).toBe(0);
  });

  it('approval needs a recent sign-in; the lookup does not', async () => {
    const { code } = await startPairing();
    const stale = { user: 'alice', authenticatedAt: h.now() - 601 };
    expect((await h.call('POST', '/api/v1/me/pair/approve', { as: stale, body: { code } })).status).toBe(200);
    const confirm = await h.call('POST', '/api/v1/me/pair/approve', { as: stale, body: { code, confirm: true } });
    expect(confirm.status).toBe(403);
    expect(confirm.body.errorCode).toBe('fresh_sign_in_required');
    // Nothing was created; a fresh sign-in then works.
    const fresh = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code, confirm: true } });
    expect(fresh.status).toBe(201);
  });

  it('needs a signed-in person at all', async () => {
    const { code } = await startPairing();
    const res = await h.call('POST', '/api/v1/me/pair/approve', { body: { code, confirm: true } });
    expect(res.status).toBe(401);
    expect(res.body.errorCode).toBe('not_signed_in');
  });

  it('wrong codes are rate-limited per person', async () => {
    await h.user('guesser');
    let last = 0;
    for (let i = 0; i < 12; i++) {
      last = (await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'guesser' }, body: { code: generatePairingCode() } })).status;
    }
    expect(last).toBe(429);
  });
});

describe('the PC side', () => {
  it('claim before approval says pending, as often as it likes', async () => {
    const { pollSecret } = await startPairing();
    for (let i = 0; i < 3; i++) expect((await claim(pollSecret)).body).toEqual({ ok: true, status: 'pending' });
  });

  it('claim twice: the token is returned once only', async () => {
    const { code, pollSecret } = await startPairing();
    await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code, confirm: true } });
    const first = await claim(pollSecret);
    expect(first.body.status).toBe('approved');
    const second = await claim(pollSecret);
    expect(second.status).toBe(409);
    expect(second.body.errorCode).toBe('pairing_already_claimed');
    expect(second.text).not.toContain(first.body.token);
  });

  it('an unknown poll secret is a 404', async () => {
    const res = await claim(generatePollSecret());
    expect(res.status).toBe(404);
  });

  it('a PC revoked between approval and claim cannot collect a token', async () => {
    const { code, pollSecret } = await startPairing();
    const approved = await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code, confirm: true } });
    await h.call('DELETE', `/api/v1/me/devices/${approved.body.pc_device_id}`, { as: { user: 'alice' } });
    const res = await claim(pollSecret);
    expect(res.status).toBe(410);
    expect(res.body.errorCode).toBe('pairing_revoked');
  });

  it('an approval not collected in time expires', async () => {
    const { code, pollSecret } = await startPairing();
    await h.call('POST', '/api/v1/me/pair/approve', { as: { user: 'alice' }, body: { code, confirm: true } });
    h.advance(601);
    expect((await claim(pollSecret)).status).toBe(410);
  });

  it('refuses a reused code hash or poll hash', async () => {
    const code = generatePairingCode();
    const body = { name: 'PC', platform: 'linux', code_hash: await sha256Hex(code), poll_hash: await sha256Hex(generatePollSecret()) };
    expect((await h.call('POST', '/api/v1/pair/start', { body, address: '203.0.113.50' })).status).toBe(201);
    const again = await h.call('POST', '/api/v1/pair/start', { body: { ...body, poll_hash: await sha256Hex(generatePollSecret()) }, address: '203.0.113.50' });
    expect(again.status).toBe(409);
  });

  it('refuses a PC name that hides text direction or control characters', async () => {
    const res = await h.call('POST', '/api/v1/pair/start', {
      body: { name: 'Desk\u202EPC', platform: 'win32', code_hash: await sha256Hex('A'), poll_hash: await sha256Hex('B') },
      address: '203.0.113.51',
    });
    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe('invalid_characters');
  });

  it('pair/start is rate-limited per address', async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await startPairing('PC', 'win32', '203.0.113.99')).res.status;
    expect(last).toBe(429);
    const other = await startPairing('PC', 'win32', '203.0.113.98');
    expect(other.res.status).toBe(201);
  });
});
