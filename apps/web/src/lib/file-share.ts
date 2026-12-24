/**
 * Sharing a file this device has already opened, through the device's own share sheet. Nothing is
 * fetched and nothing is sent by this app: the bytes are handed to whatever the person picks.
 */
import { MADE_MIME, type MadeType } from './core';

export interface Shareable {
  type: MadeType;
  bytes: Uint8Array<ArrayBuffer>;
}

const fileOf = (name: string, f: Shareable): File => new File([f.bytes], name, { type: MADE_MIME[f.type] });

/** True when this browser says it can share this very file. */
export function canShareFile(name: string, f: Shareable): boolean {
  try {
    return typeof navigator !== 'undefined' && typeof navigator.share === 'function' && navigator.canShare?.({ files: [fileOf(name, f)] }) === true;
  } catch {
    return false;
  }
}

/** Opens the share sheet with the file attached. Closing the sheet is not an error. */
export async function shareFile(name: string, f: Shareable): Promise<void> {
  try {
    await navigator.share({ files: [fileOf(name, f)] });
  } catch {
    // Closed by the person, or refused by the browser: Download is still there.
  }
}
