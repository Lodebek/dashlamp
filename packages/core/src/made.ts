/**
 * Files a session made: what may be shown on a person's devices, how the list of them and the
 * bytes of one of them are bound to their place before sealing, and the limits both ends and the
 * server share. Pure: no Node, no DOM.
 *
 * The PC uploads a sealed list when a turn ends. The bytes of a file are uploaded, as sealed
 * chunks, only when a device of the person's asks for that file by its id.
 */
import { canonicalJson } from './canonical.js';
import { PRODUCT } from './types.js';
import { isPlainObject } from './util.js';

/** The only kinds of file whose bytes are ever sent. Decided by the first bytes, never by the name. */
export type MadeType = 'png' | 'jpeg' | 'gif' | 'webp' | 'pdf';

export const MADE_MIME: Readonly<Record<MadeType, string>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
};

/** The largest file whose bytes are sent. */
export const MADE_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** The most files of one turn that can be opened from a device; the rest are listed by name and size. */
export const MADE_MAX_OPENABLE_PER_TURN = 20;
/** The most files one list names; how many more there were is said as a number. */
export const MADE_MAX_LISTED = 100;
export const MADE_NAME_CHARS = 200;
/**
 * The plain bytes of one chunk. Sealed and wrapped for the hosting firewall (two rounds of base64)
 * a chunk of this size stays well under 1 MB on the wire.
 */
export const FILE_CHUNK_BYTES = 384 * 1024;
export const MAX_FILE_PARTS = Math.ceil(MADE_MAX_FILE_BYTES / FILE_CHUNK_BYTES);
/** The most body the chunk upload route accepts (inside the wrapper). */
export const MAX_FILE_UPLOAD_BODY_BYTES = 768 * 1024;
/** How long uploaded chunks and lists are kept. */
export const FILE_KEEP_SECONDS = 3600;
/** How long a request for a file waits for its PC (counted again from each chunk that arrives). */
export const FILE_REQUEST_SECONDS = 120;
/** The most sealed chunk data one account may have waiting on the server. */
export const MAX_WAITING_FILE_BYTES = 100 * 1024 * 1024;
export const TOO_MUCH_WAITING = 'Too much waiting, try again in a few minutes.';
/** The most file requests one PC is given in one sync. */
export const MAX_FILE_REQUESTS_PER_SYNC = 5;

export interface MadeFile {
  /** Random, issued by the PC. A device asks by this and nothing else. */
  id: string;
  /** The file's name, without folders. */
  name: string;
  size: number;
  /** Null: listed by name and size only; its bytes are never sent. */
  type: MadeType | null;
  /** For a PDF, when it was cheap to tell. */
  pages?: number;
  /** Unix seconds (PC clock) the turn that made it ended. */
  at: number;
}

export interface MadeList {
  v: 1;
  files: MadeFile[];
  /** Files left out of the list because there were too many. */
  more: number;
}

/** A device asked for the bytes of a file. */
export interface FileRequest {
  session_id: string;
  file_id: string;
  requested_at: number;
}

const ascii = (b: Uint8Array, at: number, s: string): boolean => {
  if (b.length < at + s.length) return false;
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};

/** How many bytes detectMadeType needs to see. */
export const MADE_SNIFF_BYTES = 16;

/** The kind of a file from its first bytes, or null when it is not one that may be shown. */
export function detectMadeType(b: Uint8Array): MadeType | null {
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 'PNG\r\n') && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a')) return 'gif';
  if (ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP')) return 'webp';
  if (ascii(b, 0, '%PDF-')) return 'pdf';
  return null;
}

export const filePartsOf = (size: number): number => Math.max(1, Math.ceil(size / FILE_CHUNK_BYTES));

/** The plain length of chunk `part` of a file of `size` bytes. */
export const filePartLength = (size: number, part: number): number => Math.max(0, Math.min(FILE_CHUNK_BYTES, size - part * FILE_CHUNK_BYTES));

export const MADE_LIST_PURPOSE = `${PRODUCT.slug}-made-list-v1`;
export const FILE_CHUNK_PURPOSE = `${PRODUCT.slug}-file-chunk-v1`;

export function madeListContext(c: { session_id: string; pc_device_id: string }): string {
  return canonicalJson({ purpose: MADE_LIST_PURPOSE, session_id: c.session_id, pc_device_id: c.pc_device_id });
}

/**
 * What a chunk is: which file, which place in it, out of how many, and how long the whole file is.
 * A chunk moved, swapped, or left off does not open.
 */
export function fileChunkContext(c: { session_id: string; pc_device_id: string; file_id: string; part: number; parts: number; size: number }): string {
  return canonicalJson({
    purpose: FILE_CHUNK_PURPOSE,
    session_id: c.session_id,
    pc_device_id: c.pc_device_id,
    file_id: c.file_id,
    part: c.part,
    parts: c.parts,
    size: c.size,
  });
}

/** True when `x` is a list as the PC makes it. For the reading end, after opening. */
export function isMadeList(x: unknown): x is MadeList {
  if (!isPlainObject(x) || x['v'] !== 1 || !Array.isArray(x['files']) || !Number.isInteger(x['more'])) return false;
  return x['files'].every(
    (f) =>
      isPlainObject(f) &&
      typeof f['id'] === 'string' &&
      typeof f['name'] === 'string' &&
      typeof f['size'] === 'number' &&
      typeof f['at'] === 'number' &&
      (f['type'] === null || (typeof f['type'] === 'string' && Object.hasOwn(MADE_MIME, f['type']))) &&
      (f['pages'] === undefined || typeof f['pages'] === 'number'),
  );
}
