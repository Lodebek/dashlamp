/**
 * Web Push, with node:crypto and the global fetch only (no dependency):
 *   - VAPID (RFC 8292): an ES256-signed JWT that tells the push service which server is sending.
 *   - Message encryption (RFC 8291), in the aes128gcm content coding of RFC 8188.
 *   - Delivery (RFC 8030): one POST to the subscription's endpoint, with a short timeout.
 *
 * THIS IS THE ONLY FILE IN THE SERVER THAT MAKES AN OUTBOUND NETWORK CALL, and the address it
 * calls came from a browser. So an address is used only if it is https on the host of a known
 * push service (pushEndpointProblem). The API checks it when a phone registers it and this file
 * checks it again right before every send; redirects are never followed. The list is fixed in
 * code. The one exception is a single extra origin on this machine's own loopback address, for
 * local tests: only the dev server sets it, from its command line, never from a request or an
 * environment variable. test/architecture.test.ts holds both rules in place.
 *
 * Confirmed push-service hosts (December 2026):
 *   fcm.googleapis.com                 Chrome and other Chromium browsers (Android and desktop)
 *   updates.push.services.mozilla.com  Firefox (Mozilla autopush)
 *   *.push.apple.com                   Safari on macOS, iPhone and iPad home-screen apps
 *                                      (Apple's own text: "allow access for https://*.push.apple.com")
 *   *.notify.windows.com               Edge on Windows (Windows Push Notification Services)
 */
import {
  createCipheriv,
  createECDH,
  createHash,
  createHmac,
  createPrivateKey,
  randomBytes,
  sign as signWith,
  type KeyObject,
} from 'node:crypto';

// ---------------------------------------------------------------------------------------------
// Where a push may go
// ---------------------------------------------------------------------------------------------

const EXACT_HOSTS: ReadonlySet<string> = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com']);
const HOST_SUFFIXES: readonly string[] = ['.push.apple.com', '.notify.windows.com'];
const APPLE_SUFFIX = '.push.apple.com';

/** Longest endpoint accepted. Edge's are the longest seen (a few hundred characters). */
export const MAX_ENDPOINT_CHARS = 2000;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The extra origin a dev server may allow for tests: http or https on this machine's loopback
 * address with an explicit port, and nothing else. Returns the normalised origin, or null.
 */
export function devPushOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!LOOPBACK_HOSTS.has(url.hostname) || url.port === '') return null;
  if (url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return null;
  return url.origin;
}

/**
 * Why `endpoint` may not receive pushes, or null if it may. `devOrigin` is the one loopback origin
 * a dev server allowed (see devPushOrigin); hosted copies pass null.
 */
export function pushEndpointProblem(endpoint: unknown, devOrigin: string | null): string | null {
  if (typeof endpoint !== 'string' || endpoint.length === 0) return 'missing';
  if (endpoint.length > MAX_ENDPOINT_CHARS) return 'too_long';
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return 'not_a_url';
  }
  if (url.username || url.password) return 'has_credentials';
  if (devOrigin !== null && url.origin === devOrigin) return null;
  if (url.protocol !== 'https:') return 'not_https';
  if (url.port !== '') return 'unusual_port';
  const host = url.hostname;
  if (EXACT_HOSTS.has(host)) return null;
  if (HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length)) return null;
  return 'unknown_push_service';
}

/**
 * Apple revokes a subscription that receives a push which shows no notification, so a "clear"
 * (which only closes one) must never go to an Apple endpoint.
 */
export function isAppleEndpoint(endpoint: string): boolean {
  try {
    return new URL(endpoint).hostname.endsWith(APPLE_SUFFIX);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------

const B64URL = /^[A-Za-z0-9_-]+$/;

/** Strict base64url without padding: only the one canonical spelling of each byte string. */
export function fromB64url(s: string, bytes: number): Buffer | null {
  if (typeof s !== 'string' || !B64URL.test(s)) return null;
  const out = Buffer.from(s, 'base64url');
  if (out.length !== bytes || out.toString('base64url') !== s) return null;
  return out;
}

const b64url = (b: Uint8Array | string): string => Buffer.from(b).toString('base64url');

/** A P-256 private scalar as exactly 32 bytes (OpenSSL drops leading zero bytes). */
function scalar32(d: Buffer): Buffer {
  return d.length >= 32 ? d : Buffer.concat([Buffer.alloc(32 - d.length), d]);
}

export interface VapidKeyPair {
  /** base64url of the 65-byte uncompressed P-256 point: what browsers take as applicationServerKey. */
  publicKey: string;
  /** base64url of the 32-byte private scalar. Server configuration only; never sent anywhere. */
  privateKey: string;
}

export function generateVapidKeys(): VapidKeyPair {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(scalar32(ecdh.getPrivateKey())) };
}

interface LoadedKeys {
  publicKey: string;
  signingKey: KeyObject;
}

/** Checks a configured pair (right lengths, and the public key really belongs to the private one). */
export function loadVapidKeys(pair: VapidKeyPair): LoadedKeys {
  const pub = fromB64url(pair.publicKey, 65);
  const priv = fromB64url(pair.privateKey, 32);
  if (!pub || pub[0] !== 0x04) throw new Error('VAPID_PUBLIC_KEY must be base64url of a 65-byte uncompressed P-256 public key.');
  if (!priv) throw new Error('VAPID_PRIVATE_KEY must be base64url of a 32-byte P-256 private key.');
  const ecdh = createECDH('prime256v1');
  try {
    ecdh.setPrivateKey(priv);
  } catch {
    throw new Error('VAPID_PRIVATE_KEY is not a valid P-256 private key.');
  }
  if (!ecdh.getPublicKey().equals(pub)) throw new Error('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not one key pair.');
  const signingKey = createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33, 65)), d: pair.privateKey },
    format: 'jwk',
  });
  return { publicKey: pair.publicKey, signingKey };
}

/** True if `p256dh` is base64url of an uncompressed point that is really on P-256. */
export function isUsableP256dh(p256dh: string): boolean {
  const point = fromB64url(p256dh, 65);
  if (!point || point[0] !== 0x04) return false;
  try {
    const probe = createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(point); // throws for a point that is not on the curve
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// VAPID (RFC 8292)
// ---------------------------------------------------------------------------------------------

/** A token is valid for 12 hours (the most RFC 8292 and Apple allow is 24). */
const JWT_LIFETIME_SECONDS = 12 * 3600;
/**
 * Reused until it has less than this left. Apple asks for a new token at most once an hour; this
 * makes a new one about every 11 hours per push service and server instance.
 */
const JWT_RENEW_BEFORE_EXPIRY_SECONDS = 3600;

/**
 * The Authorization header for one push service: `vapid t=<JWT>, k=<public key>`.
 * JWT header {"typ":"JWT","alg":"ES256"}; claims {aud: the push service's origin, exp, sub};
 * signature ES256 as raw r || s (JWS), not DER.
 */
export function vapidAuthorization(audience: string, subject: string, keys: LoadedKeys, nowSec: number): { header: string; exp: number } {
  const exp = nowSec + JWT_LIFETIME_SECONDS;
  const head = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64url(JSON.stringify({ aud: audience, exp, sub: subject }));
  const input = `${head}.${claims}`;
  const sig = signWith('sha256', Buffer.from(input), { key: keys.signingKey, dsaEncoding: 'ieee-p1363' });
  return { header: `vapid t=${input}.${b64url(sig)}, k=${keys.publicKey}`, exp };
}

// ---------------------------------------------------------------------------------------------
// Encryption (RFC 8291 with RFC 8188 aes128gcm)
// ---------------------------------------------------------------------------------------------

/** One record of 4096 bytes holds everything we send. */
const RECORD_SIZE = 4096;
/** Plaintext limit: one record minus the delimiter octet and the 16-byte tag, with room to spare. */
export const MAX_PAYLOAD_BYTES = 3000;

const hmac = (key: Uint8Array, data: Uint8Array): Buffer => createHmac('sha256', key).update(data).digest();
const ascii = (s: string): Buffer => Buffer.from(s, 'latin1');

export interface EncryptOptions {
  /** Tests only: the RFC 8291 example fixes the salt and the sender's key. */
  salt?: Buffer;
  senderPrivateKey?: Buffer;
}

/**
 * Encrypts `plaintext` for one browser. `uaPublic` is the subscription's p256dh (65 bytes),
 * `authSecret` its auth (16 bytes). Returns the whole request body: the aes128gcm header
 * (salt, record size, the sender's one-time public key) and one encrypted record.
 *
 *   ecdh_secret = ECDH(as_private, ua_public)
 *   PRK_key     = HMAC-SHA-256(auth_secret, ecdh_secret)
 *   key_info    = "WebPush: info" || 0x00 || ua_public || as_public
 *   IKM         = HMAC-SHA-256(PRK_key, key_info || 0x01)
 *   PRK         = HMAC-SHA-256(salt, IKM)
 *   CEK         = HMAC-SHA-256(PRK, "Content-Encoding: aes128gcm" || 0x00 || 0x01)[0..15]
 *   NONCE       = HMAC-SHA-256(PRK, "Content-Encoding: nonce" || 0x00 || 0x01)[0..11]
 *   record      = AES-128-GCM(CEK, NONCE, plaintext || 0x02)   (0x02: last record, no padding)
 */
export function encryptPayload(plaintext: Uint8Array, uaPublic: Buffer, authSecret: Buffer, options: EncryptOptions = {}): Buffer {
  if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error('push payload too large');
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('bad p256dh');
  if (authSecret.length !== 16) throw new Error('bad auth secret');
  const sender = createECDH('prime256v1');
  if (options.senderPrivateKey) sender.setPrivateKey(options.senderPrivateKey);
  else sender.generateKeys(); // a new key for every message
  const asPublic = sender.getPublicKey();
  const ecdhSecret = sender.computeSecret(uaPublic);

  const prkKey = hmac(authSecret, ecdhSecret);
  const keyInfo = Buffer.concat([ascii('WebPush: info'), Buffer.from([0]), uaPublic, asPublic]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));
  const salt = options.salt ?? randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([ascii('Content-Encoding: aes128gcm'), Buffer.from([0, 1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([ascii('Content-Encoding: nonce'), Buffer.from([0, 1])])).subarray(0, 12);

  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const record = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, record]);
}

// ---------------------------------------------------------------------------------------------
// Sending (RFC 8030)
// ---------------------------------------------------------------------------------------------

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushMessage {
  /** Serialised as JSON, then encrypted. Short: it may be shown on a lock screen. */
  payload: unknown;
  /** RFC 8030 Topic: a newer message with the same topic replaces one still queued. 1-32 base64url characters. */
  topic: string;
  /** How long the push service may hold it for a device that is offline. */
  ttlSeconds: number;
  /** RFC 8030 Urgency. 'high' asks the push service to wake a sleeping phone at once; absent means 'high'. */
  urgency?: 'normal' | 'high';
}

export type PushOutcome =
  | { ok: true; status: number }
  /** `gone`: the push service says this subscription no longer exists (404 or 410): delete it. */
  | { ok: false; gone: boolean; status: number | null; reason: string };

export interface PushSenderOptions {
  keys: VapidKeyPair;
  /** VAPID `sub`: the site's own https origin, so a push service can tell whose server this is. */
  subject: string;
  /** The dev server's loopback test origin (see devPushOrigin), or null. */
  devOrigin: string | null;
  /** Unix seconds. */
  now: () => number;
}

export interface PushSender {
  readonly publicKey: string;
  send(target: PushSubscriptionKeys, message: PushMessage, signal: AbortSignal): Promise<PushOutcome>;
}

const TOPIC = /^[A-Za-z0-9_-]{1,32}$/;

/** A Topic for one session on one PC (only its owner's subscriptions ever see it). */
export function topicFor(...parts: string[]): string {
  return createHash('sha256').update(parts.join('/')).digest('base64url').slice(0, 32);
}

export function createPushSender(options: PushSenderOptions): PushSender {
  const keys = loadVapidKeys(options.keys);
  const tokens = new Map<string, { header: string; exp: number }>();

  function authorizationFor(audience: string): string {
    const now = options.now();
    const cached = tokens.get(audience);
    if (cached && cached.exp - now > JWT_RENEW_BEFORE_EXPIRY_SECONDS) return cached.header;
    const fresh = vapidAuthorization(audience, options.subject, keys, now);
    if (tokens.size > 50) tokens.clear();
    tokens.set(audience, fresh);
    return fresh.header;
  }

  async function send(target: PushSubscriptionKeys, message: PushMessage, signal: AbortSignal): Promise<PushOutcome> {
    // Checked again here, whatever was checked when it was stored.
    const problem = pushEndpointProblem(target.endpoint, options.devOrigin);
    if (problem) return { ok: false, gone: false, status: null, reason: `endpoint_${problem}` };
    if (!TOPIC.test(message.topic)) return { ok: false, gone: false, status: null, reason: 'bad_topic' };
    const uaPublic = fromB64url(target.p256dh, 65);
    const authSecret = fromB64url(target.auth, 16);
    if (!uaPublic || !authSecret) return { ok: false, gone: false, status: null, reason: 'bad_keys' };

    let body: Buffer;
    try {
      body = encryptPayload(Buffer.from(JSON.stringify(message.payload), 'utf8'), uaPublic, authSecret);
    } catch {
      return { ok: false, gone: false, status: null, reason: 'encrypt_failed' };
    }
    const url = new URL(target.endpoint);
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: authorizationFor(url.origin),
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          ttl: String(Math.max(0, Math.floor(message.ttlSeconds))),
          urgency: message.urgency ?? 'high',
          topic: message.topic,
        },
        body: new Uint8Array(body),
        redirect: 'error',
        signal,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      return { ok: false, gone: false, status: null, reason: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network' };
    }
    // The answer's body is not needed; let the connection go back to the pool.
    await res.body?.cancel().catch(() => undefined);
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    return { ok: false, gone: res.status === 404 || res.status === 410, status: res.status, reason: `http_${res.status}` };
  }

  return { publicKey: keys.publicKey, send };
}
