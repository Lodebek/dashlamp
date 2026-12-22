/**
 * A stand-in push service: what Google's, Mozilla's, Apple's or Microsoft's would be, on this
 * machine. It hands out subscriptions the way a browser gets them from its push service (an
 * endpoint URL on the service, plus the browser's own key pair and auth secret), records every
 * push it receives, and checks each one independently of the server's code:
 *   - the VAPID token (RFC 8292): an ES256 JWT signed by the key in `k`, for this service's origin;
 *   - the body (RFC 8291 / RFC 8188 aes128gcm): decrypted here with the subscription's private key.
 *
 * Used by the e2e workflow tests and by packages/server/test (which import it by path), so the
 * crypto is checked by code that was written separately from the code that sends.
 */
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ReceivedPush {
  at: number;
  path: string;
  /** Lowercase header names. */
  headers: Record<string, string>;
  body: Buffer;
  /** What this service answered. */
  status: number;
}

/** What a browser holds for one subscription; the private key never leaves the browser in real life. */
export interface StandinSubscription {
  endpoint: string;
  path: string;
  /** base64url of the 65-byte public key (PushSubscription.getKey('p256dh')). */
  p256dh: string;
  /** base64url of the 16-byte secret (PushSubscription.getKey('auth')). */
  auth: string;
  privateKey: Buffer;
}

export interface StandinPushService {
  origin: string;
  received: ReceivedPush[];
  newSubscription(): StandinSubscription;
  /** Answer this status (and these headers) for one path from now on (410 = "this subscription is gone"). */
  answer(path: string, status: number, headers?: Record<string, string>): void;
  /** Hold every answer this long before replying. */
  delayMs: number;
  /** Pushes received for one subscription. */
  for(sub: StandinSubscription): ReceivedPush[];
  close(): Promise<void>;
}

const b64 = (b: Buffer): string => b.toString('base64url');

export async function startPushService(): Promise<StandinPushService> {
  const received: ReceivedPush[] = [];
  const answers = new Map<string, { status: number; headers: Record<string, string> }>();
  const service: StandinPushService = {
    origin: '',
    received,
    delayMs: 0,
    newSubscription() {
      const ecdh = createECDH('prime256v1');
      ecdh.generateKeys();
      const path = `/push/${randomUUID()}`;
      return { endpoint: `${service.origin}${path}`, path, p256dh: b64(ecdh.getPublicKey()), auth: b64(randomBytes(16)), privateKey: ecdh.getPrivateKey() };
    },
    answer(path, status, headers = {}) {
      answers.set(path, { status, headers });
    },
    for(sub) {
      return received.filter((r) => r.path === sub.path);
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  const server: Server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const path = (req.url ?? '/').split('?')[0]!;
      const set = answers.get(path);
      const status = req.method !== 'POST' ? 405 : (set?.status ?? 201);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers[k.toLowerCase()] = v;
      received.push({ at: Date.now(), path, headers, body: Buffer.concat(chunks), status });
      setTimeout(() => {
        res.writeHead(status, { 'content-type': 'text/plain', ...(set?.headers ?? {}) });
        res.end(status === 201 ? '' : 'stand-in push service says no');
      }, service.delayMs);
    });
  });
  // Sockets held open by a slow answer must not keep the test process alive after close().
  server.keepAliveTimeout = 1000;
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  service.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = service.close;
  service.close = async () => {
    server.closeAllConnections();
    await close();
  };
  return service;
}

// -------------------------------------------------------------------------------------------
// Checking what arrived
// -------------------------------------------------------------------------------------------

const hmac = (key: Buffer, data: Buffer): Buffer => createHmac('sha256', key).update(data).digest();

/** RFC 8291 decryption, as the browser does it. Returns the plaintext without its delimiter. */
export function decryptPush(body: Buffer, sub: { privateKey: Buffer; p256dh: string; auth: string }): Buffer {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const record = body.subarray(21 + idlen);
  if (idlen !== 65) throw new Error(`key id length ${idlen}, expected 65`);
  if (record.length > rs) throw new Error('more than one record');
  const ua = createECDH('prime256v1');
  ua.setPrivateKey(sub.privateKey);
  const uaPublic = Buffer.from(sub.p256dh, 'base64url');
  const ecdhSecret = ua.computeSecret(asPublic);
  const prkKey = hmac(Buffer.from(sub.auth, 'base64url'), ecdhSecret);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'latin1')).subarray(0, 16);
  const nonce = hmac(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'latin1')).subarray(0, 12);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  // Strip padding zeros, then the delimiter: 0x02 marks the last record.
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error('missing last-record delimiter');
  return padded.subarray(0, end);
}

export interface VapidCheck {
  claims: { aud: string; exp: number; sub: string };
  /** base64url of the key in `k`. */
  publicKey: string;
}

/**
 * Checks `Authorization: vapid t=<jwt>, k=<key>` the way a push service does: the JWT is ES256,
 * its signature verifies with `k`, its audience is this service's origin, and (given the time)
 * it has not expired and does not run more than 24 hours ahead. Throws if not.
 */
export function verifyVapid(authorization: string | undefined, audience: string, nowSec?: number): VapidCheck {
  const m = /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+), k=([A-Za-z0-9_-]+)$/.exec(authorization ?? '');
  if (!m) throw new Error(`not a vapid Authorization header: ${String(authorization).slice(0, 40)}`);
  const [head, payload, sig] = m[1]!.split('.') as [string, string, string];
  const header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as { alg?: string; typ?: string };
  if (header.alg !== 'ES256') throw new Error(`JWT alg ${header.alg}`);
  const k = Buffer.from(m[2]!, 'base64url');
  if (k.length !== 65 || k[0] !== 4) throw new Error('k is not an uncompressed P-256 key');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64(k.subarray(1, 33)), y: b64(k.subarray(33)) }, format: 'jwk' });
  const ok = verify('sha256', Buffer.from(`${head}.${payload}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  if (!ok) throw new Error('VAPID JWT signature does not verify');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as VapidCheck['claims'];
  if (claims.aud !== audience) throw new Error(`JWT aud ${claims.aud}, expected ${audience}`);
  if (!/^(https:|mailto:)/.test(claims.sub)) throw new Error(`JWT sub ${claims.sub}`);
  if (nowSec !== undefined && !(claims.exp > nowSec && claims.exp <= nowSec + 86400)) throw new Error(`JWT exp ${claims.exp} is not within 24 hours of ${nowSec}`);
  return { claims, publicKey: m[2]! };
}
