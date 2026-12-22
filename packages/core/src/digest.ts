/** The digest that binds a signed reply to the exact wait the phone showed. */

import { canonicalJson } from './canonical.js';
import { sha256Hex } from './encoding.js';
import type { ShownWait } from './types.js';

const PURPOSE = 'dashlamp/wait-digest/v1';

/** 64 lowercase hex characters, as waitDigest returns. */
export const WAIT_DIGEST_RE = /^[0-9a-f]{64}$/;

/**
 * SHA-256 (lowercase hex) of canonicalJson of exactly these members of a wait:
 * wait_event_id, session_id, kind, assistant_excerpt, detail (all of it, as received) and
 * incomplete, plus a fixed purpose string. Anything else on the object (answerable, redactions,
 * opened_at, pc_device_id, ...) is ignored, so a phone may pass the wait as it got it.
 *
 * Both sides call this one function: the phone over the wait it received and rendered (never a
 * digest from the server), the PC over the wait exactly as it uploaded it. Any difference in a
 * covered member, down to one character, gives a different digest. Throws a TypeError if detail
 * has no canonical form (see canonicalJson).
 */
export async function waitDigest(wait: ShownWait): Promise<string> {
  return sha256Hex(
    canonicalJson({
      purpose: PURPOSE,
      wait_event_id: wait.wait_event_id,
      session_id: wait.session_id,
      kind: wait.kind,
      assistant_excerpt: wait.assistant_excerpt,
      detail: wait.detail,
      incomplete: wait.incomplete,
    }),
  );
}
