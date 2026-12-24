/**
 * Whether this device may use a computer's keys, and checking what that computer signed.
 *
 * A computer publishes two public keys through the cloud. This device uses them only after its
 * person said the short code of what arrived matches the code the computer shows. From then on it
 * holds those keys and no others. Until then everything works as before; only adding files waits.
 */
import { parsePcKeys, pcKeyCode, pcSignedText, verifyCanonical, type PcPublicKeys, type Sealed } from '@/lib/core';

/** What this device remembers about one computer: the answer given, and about which keys. */
export interface PcPin {
  code: string;
  keys: PcPublicKeys;
  /** The person said the code did not match. */
  declined?: true;
}

export type PcTrust =
  /** The computer has published no keys (its program is older, or has not checked in). */
  | { state: 'no_keys' }
  | { state: 'ask'; code: string; keys: PcPublicKeys }
  | { state: 'declined'; code: string; keys: PcPublicKeys }
  | { state: 'pinned'; code: string; keys: PcPublicKeys }
  /** Pinned, and the cloud now shows other keys. Nothing new is sent to the computer. */
  | { state: 'changed'; code: string; keys: PcPublicKeys };

export async function pcTrust(published: unknown, pin: PcPin | null): Promise<PcTrust> {
  const keys = parsePcKeys(published);
  const code = keys ? await pcKeyCode(keys) : null;
  if (pin && !pin.declined) {
    if (!keys || code === pin.code) return { state: 'pinned', code: pin.code, keys: pin.keys };
    return { state: 'changed', code: code!, keys };
  }
  if (!keys || !code) return { state: 'no_keys' };
  return { state: pin && pin.code === code ? 'declined' : 'ask', code, keys };
}

/**
 * True when a page or list may be shown. With no confirmed keys for the computer, everything is
 * shown as before; with them, only what that computer signed for exactly this place.
 */
export async function fromThatPc(pin: PcPin | null, kind: 'conversation' | 'made-list', context: string, sealed: unknown, signature: string | undefined): Promise<boolean> {
  if (!pin || pin.declined) return true;
  if (!signature) return false;
  try {
    return await verifyCanonical(pcSignedText(kind, context, sealed as Sealed), signature, pin.keys.signing_jwk);
  } catch {
    return false;
  }
}

export const changedKeysWords = (pc: string): string =>
  `The code of ${pc} has changed since you confirmed it, so this device will not send it anything. Compare the new code on the Devices page.`;
