/**
 * Sending what a session made to the person's own devices: the sealed list after a turn, and the
 * sealed chunks of one file when a device asks for it. Like conversations (conversation.ts), only
 * sealed data leaves the PC, and nothing here logs a file name or its contents.
 */
import { pcSignedText, type PhoneDevicePublic } from '@dashlamp/core';
import * as C from './core.js';
import { pickReaders } from './conversation.js';
import type { Logger } from './log.js';
import { readForSending } from './made-files.js';
import type { SessionRecord, TrustStore } from './stores.js';

export interface ShareInput {
  session: SessionRecord;
  phones: readonly PhoneDevicePublic[];
  trust: TrustStore;
  pcDeviceId: string;
  log: Logger;
}

/** Uploads the session's list, sealed. 'nothing': there is no list, or no trusted device could open it. A failed upload throws. */
export async function sendMadeList(
  a: ShareInput & { upload: (list: { session_id: string; sealed: C.Sealed; signature?: string }) => Promise<void>; sign?: (text: string) => Promise<string> },
): Promise<'sent' | 'nothing'> {
  const entries = a.session.made ?? [];
  if (entries.length === 0) return 'nothing';
  const readers = await pickReaders(a.phones, a.trust);
  if (readers.length === 0) return 'nothing';
  const list: C.MadeList = {
    v: 1,
    // Field by field: the path on this PC stays here.
    files: entries.map((e) => ({ id: e.id, name: e.name, size: e.size, type: e.type, ...(e.pages ? { pages: e.pages } : {}), at: e.at })),
    more: a.session.made_more ?? 0,
  };
  const context = C.madeListContext({ session_id: a.session.session_id, pc_device_id: a.pcDeviceId });
  const sealed = await C.sealFor(readers, JSON.stringify(list), context);
  const signature = a.sign ? await a.sign(pcSignedText('made-list', context, sealed)) : undefined;
  await a.upload({ session_id: a.session.session_id, sealed, ...(signature ? { signature } : {}) });
  a.log.info('made_list_sent', { session_id: a.session.session_id, files: list.files.length, readers: readers.length });
  return 'sent';
}

/**
 * Sends one file's bytes, chunk by chunk. 'unavailable': the id is not one of this session's, or the
 * file can no longer be sent. 'no_reader': no trusted device to seal for. A failed upload throws.
 */
export async function sendFile(
  a: ShareInput & { fileId: string; upload: (chunk: Record<string, unknown>) => Promise<void> },
): Promise<'sent' | 'unavailable' | 'no_reader'> {
  const entry = a.session.made?.find((e) => e.id === a.fileId);
  if (!entry || !a.session.folder) return 'unavailable';
  const readers = await pickReaders(a.phones, a.trust);
  if (readers.length === 0) return 'no_reader';
  const bytes = await readForSending(a.session.folder, entry);
  if (!bytes) return 'unavailable';
  const size = bytes.length;
  const parts = C.filePartsOf(size);
  for (let part = 0; part < parts; part++) {
    const plain = bytes.subarray(part * C.filePartLength(size, 0), part * C.filePartLength(size, 0) + C.filePartLength(size, part));
    const context = C.fileChunkContext({ session_id: a.session.session_id, pc_device_id: a.pcDeviceId, file_id: entry.id, part, parts, size });
    const sealed = await C.sealBytesFor(readers, plain, context);
    await a.upload({ session_id: a.session.session_id, file_id: entry.id, part, parts, size, sealed });
  }
  a.log.info('file_sent', { session_id: a.session.session_id, file_id: entry.id, parts });
  return 'sent';
}

/** One file request out of the server's answer, or null when it is not the documented shape. */
export function readFileRequest(v: unknown): C.FileRequest | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const id = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
  if (!id(o.session_id) || !id(o.file_id) || typeof o.requested_at !== 'number' || !Number.isFinite(o.requested_at)) return null;
  return { session_id: o.session_id, file_id: o.file_id, requested_at: o.requested_at };
}
