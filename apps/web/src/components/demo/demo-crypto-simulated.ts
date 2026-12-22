/**
 * SIMULATED cryptography for the guided demo, so the page works before the real signing code
 * is wired in. It is not secure and does not pretend to be: the page says "simulated" while
 * this implementation is in use. It does behave honestly, though: the "signature" is a keyed
 * digest of the exact envelope, so changing one character makes verification fail, as the
 * real ECDSA check would.
 * TODO(next phase): replace with a 'webcrypto' DemoCrypto built on @dashlamp/core.
 */
import type { ReplyEnvelope, SignedReply } from '@/lib/core';
import { MAX_CLOCK_SKEW_SECONDS, MAX_REPLY_LIFETIME_SECONDS } from '@/lib/core';
import { CHECK_ORDER, type CheckId, type CheckOutcome, type DemoCrypto, type DemoVerifyContext } from './demo-machine';

/** Sorted-key JSON. TODO(replace with canonicalJson from @dashlamp/core). */
function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(',')}}`;
}

/** 64 bytes from a keyed FNV-1a chain, base64url: the same shape as a real r||s signature. */
function keyedDigest(key: string, message: string): string {
  const out = new Uint8Array(64);
  let h = 0x811c9dc5;
  const input = `${key}\u0000${message}`;
  for (let round = 0; round < 64; round++) {
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= round * 0x9e3779b1;
    out[round] = h & 0xff;
  }
  return btoa(String.fromCharCode(...out)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createSimulatedDemoCrypto(): DemoCrypto {
  // Stands in for the private key that, for real, never leaves the browser.
  const secrets = new Map<string, string>();

  return {
    kind: 'simulated',

    async createPhoneKey() {
      const bytes = new Uint8Array(10);
      crypto.getRandomValues(bytes);
      const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
      const deviceId = `phone-${hex.slice(0, 8)}`;
      secrets.set(deviceId, hex + Math.random().toString(36));
      await pause(200);
      return { deviceId, fingerprint: hex.match(/.{4}/g)!.join('-') };
    },

    async digestOf(wait) {
      // Not a real hash. It gives the same length and alphabet as the real digest and depends on the same fields.
      const raw = atob(
        keyedDigest('wait-digest', canonical([wait.wait_event_id, wait.session_id, wait.kind, wait.assistant_excerpt, wait.detail, wait.incomplete]))
          .replace(/-/g, '+')
          .replace(/_/g, '/'),
      );
      return [...raw].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('').slice(0, 64);
    },

    async sign(envelope: ReplyEnvelope): Promise<SignedReply> {
      const key = secrets.get(envelope.device_id);
      if (!key) throw new Error('No key on this device.');
      await pause(350);
      return { envelope, signature: keyedDigest(key, canonical(envelope)) };
    },

    async verify(signed: SignedReply, ctx: DemoVerifyContext): Promise<CheckOutcome[]> {
      const e = signed.envelope;
      const key = secrets.get(e.device_id);
      const tests: Record<CheckId, () => string | null> = {
        trusted_device: () => (e.device_id === ctx.trustedDeviceId && key ? null : 'This phone was never confirmed on this PC.'),
        signature: () =>
          key && keyedDigest(key, canonical(e)) === signed.signature ? null : 'The words were changed after they were signed.',
        this_pc: () => (e.pc_device_id === ctx.pcDeviceId ? null : 'It was addressed to a different PC.'),
        time_window: () =>
          e.issued_at <= ctx.nowSeconds + MAX_CLOCK_SKEW_SECONDS &&
          e.expires_at >= ctx.nowSeconds - MAX_CLOCK_SKEW_SECONDS &&
          e.expires_at - e.issued_at <= MAX_REPLY_LIFETIME_SECONDS
            ? null
            : 'It is too old, or from the future.',
        open_wait: () => {
          if (ctx.seenReplyIds.includes(e.reply_id)) return 'This exact reply was already used.';
          if (e.wait_event_id !== ctx.openWait.wait_event_id || e.session_id !== ctx.openWait.session_id) return 'That question is no longer open.';
          return null;
        },
      };
      const out: CheckOutcome[] = [];
      let failed = false;
      for (const id of CHECK_ORDER) {
        if (failed) {
          out.push({ id, status: 'skipped' });
          continue;
        }
        const problem = tests[id]();
        if (problem) {
          failed = true;
          out.push({ id, status: 'fail', detail: problem });
        } else out.push({ id, status: 'pass' });
      }
      return out;
    },
  };
}
