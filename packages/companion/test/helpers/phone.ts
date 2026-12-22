import {
  exportPublicJwk,
  exportReadingJwk,
  generateReadingKeyPair,
  readingKeyStatementText,
  signCanonical,
  fingerprint,
  generateSigningKeyPair,
  signEnvelope,
  uuid,
  waitDigest,
  type PhoneDevicePublic,
  type ReadingKeyPublic,
  type PublicKeyJwk,
  type ReplyAction,
  type ReplyEnvelope,
  type ReplyPayload,
  type SignedReply,
  type WaitSnapshot,
} from '@dashlamp/core';

/** Stands in for wait_digest where a test does not reach the digest check. Never matches a real wait. */
export const NO_DIGEST = '00'.repeat(32);

/** What a phone signs a reply against: the wait as it received and showed it. */
export async function shown(w: WaitSnapshot): Promise<{ session_id: string; wait_event_id: string; wait_digest: string }> {
  return { session_id: w.session_id, wait_event_id: w.wait_event_id, wait_digest: await waitDigest(w) };
}

/** A phone or tablet: a real non-extractable P-256 key, signing exactly as the web app does. */
export class FakePhone {
  readonly deviceId = uuid();
  private keys!: CryptoKeyPair;
  jwk!: PublicKeyJwk;
  fingerprint = '';
  /** The reading key pair, once made with makeReadingKey(). The private half opens sealed pages. */
  reading: CryptoKeyPair | null = null;
  readingKey: ReadingKeyPublic | null = null;

  constructor(readonly name: string) {}

  async init(): Promise<this> {
    this.keys = await generateSigningKeyPair();
    this.jwk = await exportPublicJwk(this.keys.publicKey);
    this.fingerprint = await fingerprint(this.jwk);
    return this;
  }

  /** Makes a reading key and vouches for it with this device's signing key (or `signer`, to play a forger). */
  async makeReadingKey(signer: CryptoKey = this.keys.privateKey, deviceId: string = this.deviceId): Promise<this> {
    this.reading = await generateReadingKeyPair();
    const reading_key_jwk = await exportReadingJwk(this.reading.publicKey);
    const issued_at = Math.floor(Date.now() / 1000);
    const signature = await signCanonical(readingKeyStatementText({ device_id: deviceId, reading_key_jwk, issued_at }), signer);
    this.readingKey = { reading_key_jwk, issued_at, signature };
    return this;
  }

  get signingKey(): CryptoKey {
    return this.keys.privateKey;
  }

  /** How the server lists this phone to the PC. */
  listing(revoked = false): PhoneDevicePublic {
    return {
      ...(this.readingKey ? { reading_key: this.readingKey } : {}),
      device_id: this.deviceId,
      name: this.name,
      public_key_jwk: this.jwk,
      fingerprint: this.fingerprint,
      created_at: Math.floor(Date.now() / 1000),
      revoked,
    };
  }

  /** `to.wait_digest` should be waitDigest() of the wait as received (see shown()); NO_DIGEST if absent. */
  envelope(
    to: { pc_device_id: string; session_id: string; wait_event_id: string; wait_digest?: string },
    action: ReplyAction,
    payload: ReplyPayload = {},
    times: { issued_at?: number; expires_at?: number } = {},
  ): ReplyEnvelope {
    const now = Math.floor(Date.now() / 1000);
    const issued = times.issued_at ?? now;
    return {
      v: 1,
      reply_id: uuid(),
      device_id: this.deviceId,
      pc_device_id: to.pc_device_id,
      session_id: to.session_id,
      wait_event_id: to.wait_event_id,
      wait_digest: to.wait_digest ?? NO_DIGEST,
      action,
      payload,
      issued_at: issued,
      expires_at: times.expires_at ?? issued + 300,
    };
  }

  sign(envelope: ReplyEnvelope): Promise<SignedReply> {
    return signEnvelope(envelope, this.keys.privateKey);
  }

  /** Signs without core's shape checks, for envelopes a real phone would refuse to send. */
  async signRaw(envelope: ReplyEnvelope): Promise<SignedReply> {
    const { canonicalJson, base64url } = await import('@dashlamp/core');
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      this.keys.privateKey,
      new TextEncoder().encode(canonicalJson(envelope)),
    );
    return { envelope, signature: base64url.encode(new Uint8Array(sig)) };
  }
}
