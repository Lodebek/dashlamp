import { describe, expect, it } from 'vitest';
import {
  detectMadeType,
  exportReadingJwk,
  FILE_CHUNK_BYTES,
  fileChunkContext,
  filePartLength,
  filePartsOf,
  generateReadingKeyPair,
  MADE_MAX_FILE_BYTES,
  MAX_FILE_PARTS,
  openSealed,
  openSealedBytes,
  sealBytesFor,
  validateSealedChunkShape,
  validateSealedShape,
  type Sealed,
} from '../src/index.js';

const bytes = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff);
const ctx = (file_id: string, part: number, parts = 2, size = FILE_CHUNK_BYTES + 100) =>
  fileChunkContext({ session_id: 's', pc_device_id: 'p', file_id, part, parts, size });

async function device() {
  const pair = await generateReadingKeyPair();
  return { pair, to: [{ device_id: 'phone', reading_key_jwk: await exportReadingJwk(pair.publicKey) }] };
}

describe('sealing bytes', () => {
  it('round trips a full chunk, every byte value included', async () => {
    const d = await device();
    const plain = bytes(FILE_CHUNK_BYTES);
    const sealed = await sealBytesFor(d.to, plain, ctx('f', 0));
    expect(validateSealedChunkShape(sealed)).toBe(true);
    // Too long to pass for a sealed text.
    expect(validateSealedShape(sealed)).toBe(false);
    const back = await openSealedBytes(sealed, 'phone', d.pair.privateKey, ctx('f', 0));
    expect(back.length).toBe(plain.length);
    expect(back.every((v, i) => v === plain[i])).toBe(true);
    await expect(openSealed(sealed, 'phone', d.pair.privateKey, ctx('f', 0))).rejects.toThrow();
  });

  it('refuses a tampered chunk', async () => {
    const d = await device();
    const sealed = await sealBytesFor(d.to, bytes(1000), ctx('f', 0));
    const flip = (s: string) => (s[10] === 'A' ? `${s.slice(0, 10)}B${s.slice(11)}` : `${s.slice(0, 10)}A${s.slice(11)}`);
    const bad: Sealed = { ...sealed, ct: flip(sealed.ct) };
    await expect(openSealedBytes(bad, 'phone', d.pair.privateKey, ctx('f', 0))).rejects.toThrow();
  });

  it('refuses a swapped, renumbered, moved or shortened chunk', async () => {
    const d = await device();
    const first = await sealBytesFor(d.to, bytes(1000, 1), ctx('f', 0));
    const second = await sealBytesFor(d.to, bytes(1000, 2), ctx('f', 1));
    const other = await sealBytesFor(d.to, bytes(1000, 3), ctx('g', 0));
    for (const [chunk, as] of [
      [second, ctx('f', 0)],
      [first, ctx('f', 1)],
      [other, ctx('f', 0)],
      [first, ctx('f', 0, 1)],
      [first, ctx('f', 0, 2, 100)],
    ] as const) {
      await expect(openSealedBytes(chunk, 'phone', d.pair.privateKey, as)).rejects.toThrow();
    }
  });

  it('cuts a file into parts that add up', () => {
    for (const size of [1, FILE_CHUNK_BYTES, FILE_CHUNK_BYTES + 1, MADE_MAX_FILE_BYTES]) {
      const parts = filePartsOf(size);
      expect(parts).toBeLessThanOrEqual(MAX_FILE_PARTS);
      expect(Array.from({ length: parts }, (_, i) => filePartLength(size, i)).reduce((a, b) => a + b, 0)).toBe(size);
    }
  });
});

describe('the kind of a file is told by its first bytes', () => {
  const of = (s: string | number[]) => detectMadeType(typeof s === 'string' ? new TextEncoder().encode(s) : Uint8Array.from(s));
  it('knows the five kinds that may be shown', () => {
    expect(of([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])).toBe('png');
    expect(of([0xff, 0xd8, 0xff, 0xe0])).toBe('jpeg');
    expect(of('GIF89a....')).toBe('gif');
    expect(of('RIFF1234WEBPVP8 ')).toBe('webp');
    expect(of('%PDF-1.7\n')).toBe('pdf');
  });
  it('knows nothing else: no SVG, HTML, text, archives or keys', () => {
    for (const s of ['<svg xmlns="x">', '<!doctype html>', 'hello', 'PK\u0003\u0004', '-----BEGIN PRIVATE KEY-----', ' %PDF-1.7', 'RIFF1234WAVE', '']) expect(of(s)).toBeNull();
  });
});
