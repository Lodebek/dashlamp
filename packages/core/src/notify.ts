/**
 * Turning notifications on for a phone or tablet: the statement the device signs with its own key.
 *
 * The server keeps a notification address for a device only when the request proves it holds that
 * device's signing key, the same rule as for replies. A signed-in browser session alone (a stolen
 * cookie, say) cannot point a device's notifications somewhere else. The statement names its
 * purpose, so it can never pass as a reply envelope, nor a reply envelope as one of these.
 */
import { canonicalJson } from './canonical.js';
import { PRODUCT } from './types.js';

export const NOTIFY_PURPOSE = `${PRODUCT.slug}-notifications-v1`;

/** How far the statement's issued_at may be from the server's clock, either way. */
export const NOTIFY_STATEMENT_MAX_SKEW_SECONDS = 300;

export interface NotifyRegistration {
  device_id: string;
  /** The address the browser's push service gave (PushSubscription.endpoint). */
  endpoint: string;
  /** base64url (no padding) of the browser's 65-byte P-256 public key for message encryption. */
  p256dh: string;
  /** base64url (no padding) of the browser's 16-byte authentication secret. */
  auth: string;
  issued_at: number;
}

/** The exact text whose UTF-8 bytes the device signs and the server verifies. */
export function notifyRegistrationText(r: NotifyRegistration): string {
  return canonicalJson({
    purpose: NOTIFY_PURPOSE,
    device_id: r.device_id,
    endpoint: r.endpoint,
    p256dh: r.p256dh,
    auth: r.auth,
    issued_at: r.issued_at,
  });
}
