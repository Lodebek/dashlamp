/**
 * This PC's own two key pairs (core pckeys.ts): one signs what it uploads, one opens what a device
 * seals to it. Made on first use and kept only here, in pc-keys.json in the state folder, with the
 * same protection as the PC token. The private halves are never sent anywhere and never logged.
 */
import fs from 'node:fs';
import path from 'node:path';
import { exportPublicJwk, exportReadingJwk, parsePcKeys, pcKeyCode, signCanonical, type PcPublicKeys } from '@dashlamp/core';
import { isPlainObject, readJsonFile } from './fsutil.js';
import { statePath } from './paths.js';

export interface PcKeys {
  public: PcPublicKeys;
  /** The short code a device shows for these keys. */
  code: string;
  sign(text: string): Promise<string>;
  openingKey: CryptoKey;
}

const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

async function make(): Promise<string> {
  const signing = await crypto.subtle.generateKey(ECDSA, true, ['sign', 'verify']);
  const opening = await crypto.subtle.generateKey(ECDH, true, ['deriveBits']);
  const body = {
    v: 1,
    signing: await crypto.subtle.exportKey('jwk', signing.privateKey),
    opening: await crypto.subtle.exportKey('jwk', opening.privateKey),
    public: {
      signing_jwk: await exportPublicJwk(signing.publicKey),
      opening_jwk: await exportReadingJwk(opening.publicKey),
    },
  };
  return `${JSON.stringify(body)}\n`;
}

/**
 * The keys, made if there are none yet. Null when the file is there but cannot be read: new keys
 * would be refused by every device that holds the old ones, so none are made in their place.
 */
export async function loadPcKeys(home: string): Promise<PcKeys | null> {
  const file = statePath(home, 'pcKeys');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
      // 'wx': two programs starting at once must end up with the same keys.
      fs.writeFileSync(file, await make(), { mode: 0o600, flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return null;
    }
  }
  const r = readJsonFile(file);
  if (r.status !== 'ok' || !isPlainObject(r.value)) return null;
  const v = r.value;
  const pub = parsePcKeys(v.public);
  if (!pub || !isPlainObject(v.signing) || !isPlainObject(v.opening)) return null;
  try {
    const signingKey = await crypto.subtle.importKey('jwk', v.signing as never, ECDSA, false, ['sign']);
    const openingKey = await crypto.subtle.importKey('jwk', v.opening as never, ECDH, false, ['deriveBits']);
    return { public: pub, code: await pcKeyCode(pub), sign: (text) => signCanonical(text, signingKey), openingKey };
  } catch {
    return null;
  }
}
