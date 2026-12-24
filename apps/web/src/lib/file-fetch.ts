/**
 * Getting one made file from its PC: ask by id, wait while the PC sends sealed chunks, open each
 * chunk on this device and join them. Everything that touches the network or a key is passed in, so
 * this can be tested without either. The bytes stay in memory.
 */
import { detectMadeType, fileChunkContext, TOO_MUCH_WAITING, type MadeFile, type MadeType } from './core';

export interface FileStatus {
  pc_device_id: string;
  parts: number;
  size: number;
  have: number;
  pending: boolean;
  refused: 'too_much_waiting' | 'gone' | null;
}

export interface FileFetchDeps {
  ask(sessionId: string, fileId: string): Promise<unknown>;
  status(sessionId: string, fileId: string): Promise<FileStatus>;
  chunk(sessionId: string, fileId: string, part: number): Promise<{ pc_device_id: string; part: number; parts: number; size: number; sealed: unknown }>;
  open(sealed: unknown, context: string): Promise<Uint8Array>;
  /** True when the cloud already knows the PC is not there. */
  pcAway(): boolean;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export type FileWait = { phase: 'asking' } | { phase: 'unreachable' } | { phase: 'receiving'; have: number; parts: number };

export class FileProblem extends Error {}

export const UNREACHABLE_AFTER_MS = 20_000;
/** A small file is usually there within a few seconds of the tap, so it is asked after often at first. */
const EAGER_FOR_MS = 6_000;
const FAST_FOR_MS = 12_000;
/** How long to wait before asking again for a request that has lapsed. */
const ASK_AGAIN_MS = 15_000;

export const unreachableText = (pcName: string): string => `${pcName} is not reachable. The file opens when it is back.`;

const codeOf = (e: unknown): string => String((e as { errorCode?: unknown } | null)?.errorCode ?? '');

export async function fetchMadeFile(
  deps: FileFetchDeps,
  input: { sessionId: string; file: MadeFile; pcName: string; signal: AbortSignal; onWait: (w: FileWait) => void },
): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: MadeType }> {
  const { sessionId, file, pcName, signal, onWait } = input;
  const check = () => {
    if (signal.aborted) throw new FileProblem('closed');
  };
  const started = deps.now();
  let askedAt = Number.NEGATIVE_INFINITY;
  let openFailures = 0;
  let stopped: FileProblem | null = null;

  const ask = async () => {
    try {
      await deps.ask(sessionId, file.id);
      askedAt = deps.now();
    } catch (e) {
      if (codeOf(e) === 'too_much_waiting') stopped = new FileProblem(TOO_MUCH_WAITING);
      else if (codeOf(e) === 'session_not_found') stopped = new FileProblem('This session is no longer listed, so its files cannot be opened.');
      // Anything else is taken for a passing failure and tried again.
    }
  };

  onWait(deps.pcAway() ? { phase: 'unreachable' } : { phase: 'asking' });
  await ask();

  for (;;) {
    check();
    if (stopped) throw stopped;
    let st: FileStatus | null = null;
    try {
      st = await deps.status(sessionId, file.id);
    } catch {
      st = null;
    }
    check();
    if (st?.refused === 'too_much_waiting') throw new FileProblem(TOO_MUCH_WAITING);
    if (st?.refused === 'gone') throw new FileProblem(`${pcName} no longer has this file, or it has changed into something that cannot be shown.`);

    if (st && st.parts > 0 && st.have >= st.parts) {
      onWait({ phase: 'receiving', have: st.have, parts: st.parts });
      try {
        const out = new Uint8Array(st.size);
        let at = 0;
        for (let part = 0; part < st.parts; part++) {
          const c = await deps.chunk(sessionId, file.id, part);
          check();
          const context = fileChunkContext({ session_id: sessionId, pc_device_id: c.pc_device_id, file_id: file.id, part, parts: st.parts, size: st.size });
          const bytes = await deps.open(c.sealed, context);
          if (at + bytes.length > out.length) throw new Error('too long');
          out.set(bytes, at);
          at += bytes.length;
        }
        if (at !== out.length) throw new Error('too short');
        const type = detectMadeType(out);
        if (!type) throw new FileProblem('This file is not a picture or a PDF, so it is not shown.');
        return { bytes: out, type };
      } catch (e) {
        if (e instanceof FileProblem) throw e;
        // Sealed before this device was trusted, or replaced while being read: ask once more.
        if (++openFailures > 1) throw new FileProblem(`This device could not open the file. ${pcName} may not trust this device yet.`);
        await ask();
      }
    } else {
      const waited = deps.now() - started;
      if (st && st.have > 0) onWait({ phase: 'receiving', have: st.have, parts: st.parts });
      else if (deps.pcAway() || waited >= UNREACHABLE_AFTER_MS) onWait({ phase: 'unreachable' });
      if (st && !st.pending && deps.now() - askedAt >= ASK_AGAIN_MS) await ask();
    }
    const waited = deps.now() - started;
    await deps.sleep(waited < EAGER_FOR_MS ? 400 : waited < FAST_FOR_MS ? 1000 : 2000);
  }
}
