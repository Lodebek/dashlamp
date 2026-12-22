/**
 * Proves the wire formats are what the contract says, using an independent implementation
 * (Node's node:crypto) on the other side. Only this test file touches node:crypto.
 */
import { createHash, createHmac, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  base64url,
  canonicalJson,
  fingerprint,
  mintToken,
  parsePublicJwk,
  sha256Hex,
  signEnvelope,
  utf8,
  uuid,
  verifySignature,
  waitDigest,
} from '../src/index.js';
import { makeEnvelope, makePhone, type Phone } from './helpers.js';

let phone: Phone;
let ids: { device_id: string; pc_device_id: string; session_id: string; wait_event_id: string };

beforeAll(async () => {
  phone = await makePhone();
  ids = { device_id: phone.deviceId, pc_device_id: uuid(), session_id: uuid(), wait_event_id: uuid() };
});

describe('signatures: WebCrypto <-> node:crypto', () => {
  it('a WebCrypto signature verifies in node:crypto as raw r || s (IEEE P1363) over the canonical UTF-8 bytes', async () => {
    const signed = await signEnvelope(makeEnvelope(ids, { payload: { text: 'Ja, mach weiter \u2014 \u{1F44D}' } }), phone.keys.privateKey);
    const key = createPublicKey({ key: phone.jwk, format: 'jwk' });
    const bytes = utf8(canonicalJson(signed.envelope));
    const sig = base64url.decode(signed.signature);
    expect(sig.length).toBe(64);
    expect(verify('sha256', bytes, { key, dsaEncoding: 'ieee-p1363' }, sig)).toBe(true);
    // Not DER: the same bytes do not verify when read as an ASN.1 signature.
    expect(verify('sha256', bytes, { key, dsaEncoding: 'der' }, sig)).toBe(false);
    // And not over anything but the canonical form.
    const pretty = utf8(JSON.stringify(signed.envelope, null, 2));
    expect(verify('sha256', pretty, { key, dsaEncoding: 'ieee-p1363' }, sig)).toBe(false);
  });

  it('a node:crypto signature verifies with verifySignature', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = parsePublicJwk(publicKey.export({ format: 'jwk' }));
    expect(jwk).not.toBeNull();
    const envelope = makeEnvelope({ ...ids, device_id: uuid() });
    const sig = sign('sha256', utf8(canonicalJson(envelope)), { key: privateKey, dsaEncoding: 'ieee-p1363' });
    const signed = { envelope, signature: base64url.encode(sig) };
    expect(await verifySignature(signed, jwk)).toBe(true);
    expect(await verifySignature({ ...signed, envelope: { ...envelope, action: 'release', payload: {} } }, jwk)).toBe(false);
  });
});

describe('hashes and macs: WebCrypto <-> node:crypto', () => {
  it('fingerprint matches a node:crypto SHA-256 over the canonical JWK', async () => {
    const canonical = canonicalJson({ crv: phone.jwk.crv, kty: phone.jwk.kty, x: phone.jwk.x, y: phone.jwk.y });
    expect(canonical.startsWith('{"crv":"P-256","kty":"EC","x":"')).toBe(true);
    const hex = createHash('sha256').update(canonical).digest('hex');
    expect(await fingerprint(phone.jwk)).toBe(`${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}`);
  });

  it('sha256Hex matches node:crypto for text and bytes', async () => {
    for (const text of ['', 'abc', 'h\u00e9llo \u{1F600}', 'x'.repeat(10_000)]) {
      expect(await sha256Hex(text)).toBe(createHash('sha256').update(text).digest('hex'));
    }
  });

  it('a token mac is the first 12 characters of base64url(HMAC-SHA256(pepper, body))', async () => {
    const pepper = 'interop-pepper-0123456789-abcdefghij';
    const { token, tokenHash } = await mintToken({ scope: 'mcp', pepper });
    const body = token.slice(0, -13);
    expect(token.charAt(token.length - 13)).toBe('_');
    expect(token.slice(-12)).toBe(createHmac('sha256', pepper).update(body).digest('base64url').slice(0, 12));
    expect(tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
  });

  it('base64url matches node:crypto digests rendered as base64url', () => {
    for (const text of ['', 'a', 'ab', 'abc', 'abcd']) {
      const node = createHash('sha256').update(text).digest('base64url');
      const ours = base64url.encode(Uint8Array.from(createHash('sha256').update(text).digest('hex').match(/../g) ?? [], (h) => parseInt(h, 16)));
      expect(ours).toBe(node);
    }
  });
});

describe('waitDigest: the exact preimage, for anyone reimplementing it', () => {
  it('is SHA-256 hex over canonical JSON of the six shown members plus a purpose string', async () => {
    const wait = {
      wait_event_id: uuid(),
      session_id: uuid(),
      kind: 'permission' as const,
      assistant_excerpt: '{\n  "command": "rm -rf build \u2014 \u{1F44D}"\n}',
      detail: { tool: 'Bash', summary: 'Bash: rm -rf build' },
      incomplete: false,
      // Not covered: ignored, so a phone can pass the wait object it received.
      answerable: true,
      redactions: ['jwt'],
      opened_at: 1,
    };
    const preimage =
      `{"assistant_excerpt":${JSON.stringify(wait.assistant_excerpt)},"detail":{"summary":"Bash: rm -rf build","tool":"Bash"},` +
      `"incomplete":false,"kind":"permission","purpose":"dashlamp/wait-digest/v1","session_id":"${wait.session_id}","wait_event_id":"${wait.wait_event_id}"}`;
    expect(await waitDigest(wait)).toBe(createHash('sha256').update(preimage).digest('hex'));
    const sameShown = { ...wait, answerable: false, redactions: [], opened_at: 2 };
    expect(await waitDigest(sameShown)).toBe(await waitDigest(wait));
    expect(await waitDigest({ ...wait, detail: { summary: 'Bash: rm -rf build', tool: 'Bash' } })).toBe(await waitDigest(wait));
    expect(await waitDigest({ ...wait, detail: { tool: 'Bash', summary: 'Bash: rm -rf buil' } })).not.toBe(await waitDigest(wait));
  });
});
