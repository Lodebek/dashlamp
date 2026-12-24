/**
 * A software authenticator for tests: a real key pair answering exactly as a platform passkey does
 * (authenticator data, client data, a DER signature).
 */
import { base64url } from '@dashlamp/core';
import type { PasskeyAssertion, PasskeyKey, PasskeyRegistration } from '@dashlamp/core';

const enc = new TextEncoder();
const hash = async (b: Uint8Array<ArrayBuffer>): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest('SHA-256', b));

function join(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** WebCrypto gives r and s side by side; an authenticator sends DER. */
function rawToDer(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    const v = b[i]! & 0x80 ? join(Uint8Array.of(0), b.subarray(i)) : b.subarray(i);
    return join(Uint8Array.of(2, v.length), v);
  };
  const body = join(int(raw.subarray(0, 32)), int(raw.subarray(32)));
  return join(Uint8Array.of(0x30, body.length), body);
}

export interface AnswerOptions {
  /** Authenticator flags: 0x01 present, 0x04 verified. */
  flags?: number;
  origin?: string;
  type?: string;
  rpId?: string;
  count?: number;
}

export class SoftPasskey {
  count = 0;
  private constructor(
    readonly keys: CryptoKeyPair,
    readonly publicKey: string,
    readonly alg: -7 | -257,
    readonly rpId: string,
    readonly origin: string,
    readonly id: Uint8Array<ArrayBuffer>,
  ) {}

  static async make(origin = 'https://dashlamp.test', alg: -7 | -257 = -7): Promise<SoftPasskey> {
    const keys = await crypto.subtle.generateKey(
      alg === -7 ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-256' },
      false,
      ['sign', 'verify'],
    );
    const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey));
    return new SoftPasskey(keys, base64url.encode(spki), alg, new URL(origin).hostname, origin, crypto.getRandomValues(new Uint8Array(32)));
  }

  get credentialId(): string {
    return base64url.encode(this.id);
  }

  key(sign_count = 0): PasskeyKey {
    return { credential_id: this.credentialId, public_key: this.publicKey, alg: this.alg, rp_id: this.rpId, origin: this.origin, sign_count };
  }

  private async data(o: AnswerOptions, flags: number, more: Uint8Array = new Uint8Array(0)): Promise<Uint8Array<ArrayBuffer>> {
    const count = new Uint8Array(4);
    new DataView(count.buffer).setUint32(0, o.count ?? this.count);
    return join(await hash(enc.encode(o.rpId ?? this.rpId)), Uint8Array.of(o.flags ?? flags), count, more);
  }

  private client(type: string, challenge: Uint8Array, o: AnswerOptions): Uint8Array<ArrayBuffer> {
    return enc.encode(JSON.stringify({ type: o.type ?? type, challenge: base64url.encode(challenge), origin: o.origin ?? this.origin, crossOrigin: false }));
  }

  async register(challenge: Uint8Array, o: AnswerOptions = {}): Promise<PasskeyRegistration> {
    const attested = join(new Uint8Array(16), Uint8Array.of(0, this.id.length), this.id, Uint8Array.of(0xa0));
    return {
      credential_id: this.credentialId,
      public_key: this.publicKey,
      alg: this.alg,
      authenticator_data: base64url.encode(await this.data(o, 0x45, attested)),
      client_data_json: base64url.encode(this.client('webauthn.create', challenge, o)),
    };
  }

  async get(challenge: Uint8Array, o: AnswerOptions = {}): Promise<PasskeyAssertion> {
    this.count++;
    const data = await this.data(o, 0x05);
    const client = this.client('webauthn.get', challenge, o);
    const signed = join(data, await hash(client));
    const raw = new Uint8Array(
      await crypto.subtle.sign(this.alg === -7 ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5', this.keys.privateKey, signed),
    );
    return {
      credential_id: this.credentialId,
      authenticator_data: base64url.encode(data),
      client_data_json: base64url.encode(client),
      signature: base64url.encode(this.alg === -7 ? rawToDer(raw) : raw),
    };
  }
}
