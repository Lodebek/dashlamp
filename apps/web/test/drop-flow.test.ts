import { describe, expect, it } from 'vitest';
import { DROP_MAX_FILE_BYTES, DROP_UNREACHABLE_AFTER_SECONDS, generateReadingKeyPair, exportReadingJwk, generateSigningKeyPair, signFileDrop } from '@dashlamp/core';
import type { DropResponse } from '../src/data/wire';
import { dropTitle, pickProblem, sendDrop, type DropDeps, type DropState, type PickedFile } from '../src/lib/drop-flow';

const file = (name: string, size: number): PickedFile => ({ name, size, read: async () => new Uint8Array(size).fill(7) });

async function rig(over: Partial<DropDeps> = {}) {
  const signing = await generateSigningKeyPair();
  const reading = await generateReadingKeyPair();
  let clock = 1_700_000_000_000;
  const calls: string[] = [];
  const have: [number, number][] = [];
  const at = (status: DropResponse['status']): DropResponse => ({ request_id: 'r', pc_device_id: 'p', status, reason: null, file: null, held: false, have: [...have] });
  const deps: DropDeps = {
    requestId: '11111111-1111-4111-8111-111111111111',
    deviceId: '22222222-2222-4222-8222-222222222222',
    pcDeviceId: '33333333-3333-4333-8333-333333333333',
    sessionId: '44444444-4444-4444-8444-444444444444',
    openingJwk: await exportReadingJwk(reading.publicKey),
    note: 'for the report',
    files: [file('notes.txt', 300_000), file('list.csv', 10)],
    sign: (d) => signFileDrop(d, signing.privateKey),
    declare: async () => (calls.push('declare'), at('uploading')),
    chunk: async (_id, body) => {
      calls.push(`chunk ${body.file}.${body.part}`);
      have.push([body.file, body.part]);
      return at(body.file === 1 ? 'ready' : 'uploading');
    },
    get: async () => (calls.push('get'), at('added')),
    withdraw: async () => (calls.push('withdraw'), at('withdrawn')),
    sleep: async (ms) => void (clock += ms),
    now: () => clock,
    ...over,
  };
  const states: DropState[] = [];
  return { deps, calls, states, at, have, report: (s: DropState) => void states.push(s) };
}

describe('sending added files', () => {
  it('sends every piece, reports progress per file, then says where they went', async () => {
    const r = await rig();
    await sendDrop(r.deps, r.report);
    expect(r.calls[0]).toBe('declare');
    expect(r.calls.filter((c) => c.startsWith('chunk')).length).toBeGreaterThan(1);
    const progress = r.states.filter((s) => s.kind === 'sending');
    expect(progress.at(-1)).toMatchObject({ sent: [300_000, 10] });
    const last = r.states.at(-1)!;
    expect(last.kind).toBe('added');
    expect(dropTitle(last, 'Studio PC', 'Report', [])).toBe('Added to Report on Studio PC');
  });

  it('carries on after a failed call, without sending again what arrived', async () => {
    const r = await rig();
    const good = r.deps.chunk;
    let n = 0;
    r.deps.chunk = async (id, body) => {
      if (n++ === 1) throw new Error('network');
      return good(id, body);
    };
    await expect(sendDrop(r.deps, r.report)).rejects.toThrow('network');
    r.calls.length = 0;
    r.deps.declare = async () => r.at('uploading');
    await sendDrop(r.deps, r.report);
    expect(r.calls).not.toContain('chunk 0.0');
    expect(r.states.at(-1)!.kind).toBe('added');
  });

  it('says the computer is not reachable only after taking the send back', async () => {
    const r = await rig();
    r.deps.get = async () => r.at('ready');
    await sendDrop(r.deps, r.report);
    expect(r.calls).toContain('withdraw');
    const last = r.states.at(-1)!;
    expect(dropTitle(last, 'Studio PC', 'Report', [])).toBe('Studio PC is not reachable. Nothing was added.');
    expect(DROP_UNREACHABLE_AFTER_SECONDS).toBeGreaterThan(0);
  });

  it('gives the computer\'s reason in plain words, naming the file', async () => {
    const r = await rig();
    r.deps.get = async () => ({ ...r.at('refused'), reason: 'bad_name', file: 1 });
    await sendDrop(r.deps, r.report);
    expect(dropTitle(r.states.at(-1)!, 'Studio PC', 'Report', ['notes.txt', 'list.csv'])).toBe('Nothing was added. "list.csv" has a name that is not allowed.');
  });

  it('refuses names and sizes before anything is read', () => {
    expect(pickProblem([{ name: 'CLAUDE.md', size: 1 }])).toMatch(/not allowed/);
    expect(pickProblem([{ name: 'big.bin', size: DROP_MAX_FILE_BYTES + 1 }])).toMatch(/over 10 MB/);
    expect(pickProblem(Array.from({ length: 21 }, (_, i) => ({ name: `f${i}.txt`, size: 1 })))).toMatch(/at most 20/);
    expect(pickProblem([{ name: 'ok.txt', size: 1 }])).toBeNull();
  });
});
