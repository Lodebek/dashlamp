/** Sending added files, what happens after "Sign and send", and the words for it. No React here, so it can be tested. */
import {
  DROP_LIFETIME_SECONDS,
  DROP_MAX_FILE_BYTES,
  DROP_MAX_FILES,
  DROP_MAX_TOTAL_BYTES,
  DROP_PURPOSE,
  DROP_UNREACHABLE_AFTER_SECONDS,
  dropChunkContext,
  dropLimitProblem,
  dropMessageContext,
  dropPartBytes,
  filePartsOf,
  okDropName,
  sealBytesFor,
  sealFor,
  toHex,
  type FileDrop,
  type PublicKeyJwk,
  type Sealed,
  type SignedFileDrop,
} from '@/lib/core';
import type { DropResponse } from '@/data/wire';

const POLL_MS = 1500;
/** The computer has the files but has not said what became of them. */
export const GIVE_UP_AFTER_MS = 5 * 60_000;

export interface PickedFile {
  name: string;
  size: number;
  read(): Promise<Uint8Array>;
}

const MB = 1024 * 1024;

/** Why these files cannot be added, in plain words, or null. The computer checks the same again. */
export function pickProblem(files: readonly { name: string; size: number }[]): string | null {
  const bad = files.find((f) => !okDropName(f.name));
  if (bad) return `"${bad.name}" cannot be added: that name is not allowed (hidden files, agent instruction files and device names are refused).`;
  const limit = dropLimitProblem(files.map((f) => f.size));
  if (!limit) return null;
  if (limit.reason === 'too_many_files') return `Add at most ${DROP_MAX_FILES} files at a time.`;
  if (limit.reason === 'file_too_large') return `"${files[limit.file!]!.name}" is over ${DROP_MAX_FILE_BYTES / MB} MB, the most one file can be.`;
  return `Together these are over ${DROP_MAX_TOTAL_BYTES / MB} MB, the most for one send.`;
}

export interface DropDeps {
  requestId: string;
  deviceId: string;
  pcDeviceId: string;
  sessionId: string;
  /** The computer's opening key, as confirmed on this device. */
  openingJwk: PublicKeyJwk;
  note: string;
  files: readonly PickedFile[];
  sign(drop: FileDrop): Promise<SignedFileDrop>;
  declare(body: { request_id: string; pc_device_id: string; session_id: string; sizes: number[]; sealed: Sealed }): Promise<DropResponse>;
  chunk(requestId: string, body: { file: number; part: number; sealed: Sealed }): Promise<DropResponse>;
  get(requestId: string): Promise<DropResponse>;
  /** Takes the send back if the computer has not taken it; answers with where it stands. */
  withdraw(requestId: string): Promise<DropResponse>;
  sleep(ms: number): Promise<void>;
  /** Milliseconds since the epoch. */
  now(): number;
}

export type DropState =
  | { kind: 'preparing' }
  | { kind: 'sending'; sent: number[] }
  | { kind: 'waiting'; sent: number[]; taken: boolean }
  | { kind: 'added'; held: boolean }
  | { kind: 'refused'; reason: string; file: number | null }
  | { kind: 'unreachable' }
  | { kind: 'no_answer' };

function settled(r: DropResponse): DropState | null {
  if (r.status === 'added') return { kind: 'added', held: r.held };
  if (r.status === 'refused') return { kind: 'refused', reason: r.reason ?? '', file: r.file };
  if (r.status === 'withdrawn') return { kind: 'unreachable' };
  return null;
}

/**
 * Sends one set of files and watches until it is over. Calling it again with the same request id
 * carries on where it stopped: the server says which pieces it already has. A failed call throws.
 */
export async function sendDrop(d: DropDeps, report: (s: DropState) => void, stopped: () => boolean = () => false): Promise<void> {
  report({ kind: 'preparing' });
  const bytes: Uint8Array[] = [];
  for (const f of d.files) bytes.push(await f.read());
  const issued = Math.floor(d.now() / 1000);
  const drop: FileDrop = {
    purpose: DROP_PURPOSE,
    v: 1,
    request_id: d.requestId,
    device_id: d.deviceId,
    pc_device_id: d.pcDeviceId,
    session_id: d.sessionId,
    note: d.note,
    issued_at: issued,
    expires_at: issued + DROP_LIFETIME_SECONDS,
    files: await Promise.all(
      bytes.map(async (b, i) => ({ name: d.files[i]!.name, size: b.length, sha256: toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>))) })),
    ),
  };
  const to = [{ device_id: d.pcDeviceId, reading_key_jwk: d.openingJwk }];
  const at = { pc_device_id: d.pcDeviceId, session_id: d.sessionId, request_id: d.requestId };
  const sealed = await sealFor(to, JSON.stringify(await d.sign(drop)), dropMessageContext(at));
  let state = await d.declare({ request_id: d.requestId, pc_device_id: d.pcDeviceId, session_id: d.sessionId, sizes: bytes.map((b) => b.length), sealed });

  const have = new Set(state.have.map(([f, p]) => `${f}.${p}`));
  const sent = bytes.map(() => 0);
  for (const [i, b] of bytes.entries()) {
    const parts = filePartsOf(b.length);
    for (let part = 0; part < parts && state.status === 'uploading'; part++) {
      if (stopped()) return;
      const plain = dropPartBytes(b, part);
      if (!have.has(`${i}.${part}`)) {
        const piece = await sealBytesFor(to, plain, dropChunkContext({ ...at, file: i, part, parts, size: b.length }));
        state = await d.chunk(d.requestId, { file: i, part, sealed: piece });
      }
      sent[i] = sent[i]! + plain.length;
      report({ kind: 'sending', sent: [...sent] });
    }
  }

  const all = bytes.map((b) => b.length);
  const began = d.now();
  let taken = state.status === 'taken';
  report({ kind: 'waiting', sent: all, taken });
  let end = settled(state);
  while (!end && !stopped()) {
    await d.sleep(POLL_MS);
    const waited = d.now() - began;
    let r: DropResponse | null = null;
    try {
      // "Nothing was added" is only said once the send has really been taken back.
      r = !taken && waited >= DROP_UNREACHABLE_AFTER_SECONDS * 1000 ? await d.withdraw(d.requestId) : await d.get(d.requestId);
    } catch {
      // This device may be offline for a moment; ask again.
    }
    if (stopped()) return;
    end = r ? settled(r) : null;
    if (!end && r?.status === 'taken' && !taken) {
      taken = true;
      report({ kind: 'waiting', sent: all, taken });
    }
    if (!end && waited >= GIVE_UP_AFTER_MS) end = { kind: 'no_answer' };
  }
  if (end) report(end);
}

/** Why the computer said no, in plain words. */
export function dropRefusalText(reason: string, pc: string, file: string | null): string {
  const named = file ? `"${file}"` : 'A file';
  switch (reason) {
    case 'unknown_device':
    case 'revoked_device':
      return `${pc} does not trust this device. Pair it, then press Yes on the computer.`;
    case 'bad_signature':
      return 'The signature did not match this device.';
    case 'not_unlocked':
      return `${pc} had no recent unlock from this device. Close the app, open and unlock it, then try again.`;
    case 'expired':
    case 'not_yet_valid':
    case 'lifetime_too_long':
      return `It was out of date when it arrived. Check the clock on this device and on ${pc}.`;
    case 'replayed':
      return 'It had already been used.';
    case 'unknown_session':
      return `${pc} no longer has this session.`;
    case 'session_closed':
      return 'The session can no longer be told: its window was closed or it has been idle too long.';
    case 'bad_name':
      return `${named} has a name that is not allowed.`;
    case 'too_many_files':
    case 'file_too_large':
    case 'too_much':
      return 'The files are over the size limits.';
    case 'sealed_for_other_keys':
      return `${pc} could not open it. Compare its code again on the Devices page.`;
    case 'wrong_files':
    case 'altered':
    case 'wrong_hash':
      return `${named} did not arrive as it was sent.`;
    case 'folder_unusable':
      return `The session folder on ${pc} cannot take files (dashlamp-inbox must be an ordinary folder).`;
    case 'write_failed':
      return `${pc} could not write the files. Check its disk.`;
    default:
      return `${pc} could not read it. Update the program on that computer.`;
  }
}

/** The line shown for where a send stands. */
export function dropTitle(state: DropState, pc: string, session: string, names: readonly string[]): string {
  switch (state.kind) {
    case 'preparing':
      return 'Getting the files ready';
    case 'sending':
      return `Sending to ${pc}`;
    case 'waiting':
      return state.taken ? `${pc} has the files and is checking them` : `Waiting for ${pc} to take them`;
    case 'added':
      return `Added to ${session} on ${pc}`;
    case 'refused':
      return `Nothing was added. ${dropRefusalText(state.reason, pc, state.file === null ? null : (names[state.file] ?? null))}`;
    case 'unreachable':
      return `${pc} is not reachable. Nothing was added.`;
    case 'no_answer':
      return `${pc} did not say what became of the files. Look in its dashlamp-inbox folder before sending again.`;
  }
}
