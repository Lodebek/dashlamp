/**
 * Minimal typings for the few Node built-ins the tests use. The package's only dev dependencies
 * are typescript and vitest, so @types/node is not installed; the library itself never touches
 * Node built-ins (test/purity.test.ts enforces that).
 */

declare module 'node:crypto' {
  export interface KeyObject {
    readonly type: 'public' | 'private' | 'secret';
    export(options: { format: 'jwk' }): Record<string, unknown>;
  }
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: 'hex' | 'base64url'): string;
  }
  export function createPublicKey(key: { key: object; format: 'jwk' }): KeyObject;
  export function createHash(algorithm: 'sha256'): Hash;
  export function createHmac(algorithm: 'sha256', key: string): Hash;
  export function generateKeyPairSync(
    type: 'ec',
    options: { namedCurve: 'P-256' },
  ): { publicKey: KeyObject; privateKey: KeyObject };
  export function sign(
    algorithm: 'sha256',
    data: Uint8Array,
    key: { key: KeyObject; dsaEncoding: 'ieee-p1363' | 'der' },
  ): Uint8Array;
  export function verify(
    algorithm: 'sha256',
    data: Uint8Array,
    key: { key: KeyObject; dsaEncoding: 'ieee-p1363' | 'der' },
    signature: Uint8Array,
  ): boolean;
}

declare module 'node:fs' {
  export function readFileSync(path: URL, encoding: 'utf8'): string;
  export function readdirSync(path: URL): string[];
}
