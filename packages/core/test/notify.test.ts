import { describe, expect, it } from 'vitest';
import {
  exportPublicJwk,
  generateSigningKeyPair,
  notifyRegistrationText,
  NOTIFY_PURPOSE,
  signCanonical,
  verifyCanonical,
  type NotifyRegistration,
} from '../src/index.js';

const reg: NotifyRegistration = {
  device_id: '2b5e9a2c-3c1d-4c55-9a51-6f1f0b7d9e01',
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc:def',
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  issued_at: 1_797_681_600,
};

describe('the notification registration statement', () => {
  it('is canonical JSON that names its purpose', () => {
    const text = notifyRegistrationText(reg);
    expect(JSON.parse(text)).toEqual({ ...reg, purpose: NOTIFY_PURPOSE });
    // Keys sorted, no whitespace: the same bytes on the phone and on the server.
    expect(text.startsWith('{"auth":')).toBe(true);
    expect(text).not.toMatch(/\s/);
  });

  it('a signature over it verifies with the device key, and not after any change', async () => {
    const keys = await generateSigningKeyPair();
    const jwk = await exportPublicJwk(keys.publicKey);
    const sig = await signCanonical(notifyRegistrationText(reg), keys.privateKey);
    expect(await verifyCanonical(notifyRegistrationText(reg), sig, jwk)).toBe(true);
    for (const changed of [
      { ...reg, endpoint: 'https://fcm.googleapis.com/fcm/send/other' },
      { ...reg, device_id: '2b5e9a2c-3c1d-4c55-9a51-6f1f0b7d9e02' },
      { ...reg, issued_at: reg.issued_at + 1 },
      { ...reg, auth: 'AAAAAAAAAAAAAAAAAAAAAA' },
    ]) {
      expect(await verifyCanonical(notifyRegistrationText(changed), sig, jwk)).toBe(false);
    }
    const other = await exportPublicJwk((await generateSigningKeyPair()).publicKey);
    expect(await verifyCanonical(notifyRegistrationText(reg), sig, other)).toBe(false);
  });
});
