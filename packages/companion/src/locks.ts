/**
 * The PC's own gate for a device whose fingerprint or face lock is on (core unlock.ts). What this
 * PC holds about a device's lock it took from a statement signed by the device's trusted key; the
 * server only carries it. A reply, start, file drop or end from such a device must carry the
 * passkey's answer to an unlock made within the last 12 hours.
 */
import { checkDeviceProof, parseDeviceProof, type ProofRefusal } from '@dashlamp/core';
import type { TrustStore } from './stores.js';

/** Why this PC will not act on a verified message from this device, or null. `risky` is the reply that allows a high-risk step. */
export async function unlockRefusal(trust: TrustStore, deviceId: string, proof: unknown, now: number, risky?: unknown): Promise<ProofRefusal | null> {
  // A message from a locked device brings its statement with it, so a lock turned on a moment ago is already held to.
  const carried = parseDeviceProof(proof)?.lock;
  if (carried) await trust.applyLock(deviceId, carried);
  const lock = trust.get(deviceId)?.lock;
  if (!lock?.on) return null;
  const checked = await checkDeviceProof({ lock, deviceId, proof, now, ...(risky === undefined ? {} : { risky }) });
  return checked.ok ? null : checked.reason;
}
