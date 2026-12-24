/**
 * Made files on the phone: where they sit in the conversation, and getting one from the PC, with real
 * sealing and a stand-in cloud. A PC that is not there is said in plain words.
 */
import { describe, expect, it } from 'vitest';
import { fetchMadeFile, unreachableText, type FileFetchDeps, type FileStatus, type FileWait } from '../src/lib/file-fetch';
import { fileDetail, placeFiles } from '../src/lib/made-files';
import {
  exportReadingJwk,
  FILE_CHUNK_BYTES,
  fileChunkContext,
  filePartsOf,
  generateReadingKeyPair,
  openSealedBytes,
  sealBytesFor,
  TOO_MUCH_WAITING,
  type MadeFile,
} from '../src/lib/core';

const file = (over: Partial<MadeFile> = {}): MadeFile => ({ id: 'f1', name: 'chart.png', size: 10, type: 'png', at: 100, ...over });
const turn = (index: number, who: 'you' | 'agent', at: number) => ({ index, turn: { who, text: 'x', at } });

describe('where a made file is shown', () => {
  const turns = [turn(0, 'you', 10), turn(1, 'agent', 20), turn(2, 'you', 30), turn(3, 'agent', 40)];

  it('goes under the last answer written before the turn ended', () => {
    const placed = placeFiles(turns, [file({ id: 'a', at: 21 }), file({ id: 'b', at: 40 })], false);
    expect(placed.byTurn.get(1)!.map((f) => f.id)).toEqual(['a']);
    expect(placed.byTurn.get(3)!.map((f) => f.id)).toEqual(['b']);
    expect(placed.atEnd).toEqual([]);
  });

  it('waits at the end when its answer has not arrived, and hides when its turn is not loaded', () => {
    expect(placeFiles(turns.slice(0, 3), [file({ at: 45 })], false).atEnd).toHaveLength(1);
    const older = placeFiles(turns.slice(2), [file({ at: 21 })], true);
    expect([older.byTurn.size, older.atEnd.length]).toEqual([0, 0]);
  });

  it('says what a file is', () => {
    expect(fileDetail(file({ type: 'pdf', pages: 2, size: 2048 }))).toBe('PDF · 2 pages · 2 KB');
    expect(fileDetail(file({ type: null, size: 12 * 1024 * 1024 }))).toBe('12.0 MB');
  });
});

/** A PC and cloud that answer after `after` status reads; never, when null. */
async function stand(bytes: Uint8Array, o: { after: number | null; away?: boolean; refused?: FileStatus['refused']; spoil?: boolean }) {
  const reading = await generateReadingKeyPair();
  const to = [{ device_id: '11111111-1111-4111-8111-111111111111', reading_key_jwk: await exportReadingJwk(reading.publicKey) }];
  const parts = filePartsOf(bytes.length);
  let asks = 0;
  let looks = 0;
  let clock = 0;
  const waits: Array<{ at: number; w: FileWait }> = [];
  const deps: FileFetchDeps = {
    ask: async () => void asks++,
    status: async () => {
      looks++;
      const ready = o.after !== null && looks > o.after;
      return { pc_device_id: 'pc', parts: ready ? parts : 0, size: ready ? bytes.length : 0, have: ready ? parts : 0, pending: !ready, refused: o.refused ?? null };
    },
    chunk: async (s, f, part) => {
      const context = fileChunkContext({ session_id: s, pc_device_id: 'pc', file_id: f, part: o.spoil ? part + 1 : part, parts, size: bytes.length });
      const sealed = await sealBytesFor(to, bytes.subarray(part * FILE_CHUNK_BYTES, (part + 1) * FILE_CHUNK_BYTES), context);
      return { pc_device_id: 'pc', part, parts, size: bytes.length, sealed };
    },
    open: (sealed, context) => openSealedBytes(sealed, to[0]!.device_id, reading.privateKey, context),
    pcAway: () => !!o.away,
    sleep: async (ms) => {
      clock += ms;
      if (clock > 200_000) throw new Error('gave up in the test');
    },
    now: () => clock,
  };
  const run = () =>
    fetchMadeFile(deps, { sessionId: 's', file: file(), pcName: 'Desk PC', signal: new AbortController().signal, onWait: (w) => waits.push({ at: clock, w }) });
  return { run, waits, asks: () => asks };
}

const png = (size: number): Uint8Array => {
  const out = new Uint8Array(size).fill(7);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return out;
};

describe('getting a file from the PC', () => {
  it('joins the sealed chunks into the same bytes and names the type from them', async () => {
    const bytes = png(FILE_CHUNK_BYTES + 5);
    const s = await stand(bytes, { after: 2 });
    const got = await s.run();
    expect(got.type).toBe('png');
    expect(Buffer.from(got.bytes).equals(Buffer.from(bytes))).toBe(true);
  });

  it('says the PC is not reachable after a while, and still opens the file when it is back', async () => {
    const s = await stand(png(20), { after: 40 });
    expect((await s.run()).type).toBe('png');
    const first = s.waits.find((w) => w.w.phase === 'unreachable')!;
    expect(first.at).toBeGreaterThanOrEqual(20_000);
    expect(unreachableText('Desk PC')).toBe('Desk PC is not reachable. The file opens when it is back.');
  });

  it('says so at once when the PC is already known to be away', async () => {
    const s = await stand(png(20), { after: 1, away: true });
    await s.run();
    expect(s.waits[0]).toEqual({ at: 0, w: { phase: 'unreachable' } });
  });

  it('stops with plain words when there is too much waiting or the file is gone', async () => {
    await expect((await stand(png(20), { after: null, refused: 'too_much_waiting' })).run()).rejects.toThrow(TOO_MUCH_WAITING);
    await expect((await stand(png(20), { after: null, refused: 'gone' })).run()).rejects.toThrow(/no longer has this file/);
  });

  it('asks once more for chunks that will not open, then gives up', async () => {
    const s = await stand(png(20), { after: 0, spoil: true });
    await expect(s.run()).rejects.toThrow(/could not open the file/);
    expect(s.asks()).toBe(2);
  });

  it('never shows bytes that are not a picture or a PDF', async () => {
    const s = await stand(new TextEncoder().encode('<svg onload="x()"></svg>'), { after: 0 });
    await expect(s.run()).rejects.toThrow(/not a picture or a PDF/);
  });
});
