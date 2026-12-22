/**
 * REAL cryptography for the guided demo. The "phone" key is an ECDSA P-256 pair made in this
 * browser tab (non-extractable, kept in memory only, gone on reload). The "PC" check is
 * `verifyReply` from @dashlamp/core: the same function the companion on a real PC runs.
 * Nothing here talks to a server.
 */
import {
  exportPublicJwk,
  fingerprint,
  generateSigningKeyPair,
  signEnvelope,
  verifyReply,
  waitDigest,
  type PublicKeyJwk,
  type ReplyEnvelope,
  type ReplyRejection,
  type SignedReply,
} from '@/lib/core';
import { uuid } from '@/lib/device-signer';
import { CHECK_ORDER, type CheckId, type CheckOutcome, type DemoCrypto, type DemoVerifyContext } from './demo-machine';

/** Which of the five checks shown to a person each refusal belongs to, and what to say. */
const REASONS: Record<ReplyRejection, { check: CheckId; detail: string }> = {
  malformed: { check: 'signature', detail: 'The message is not in the expected form.' },
  unsupported_version: { check: 'signature', detail: 'The message is in a format this PC does not accept.' },
  unknown_device: { check: 'trusted_device', detail: 'This phone was never confirmed on this PC.' },
  revoked_device: { check: 'trusted_device', detail: 'This phone was removed from this PC.' },
  bad_signature: { check: 'signature', detail: 'The words were changed after they were signed.' },
  wrong_pc: { check: 'this_pc', detail: 'It was addressed to a different PC.' },
  lifetime_too_long: { check: 'time_window', detail: 'It asks to stay valid for too long.' },
  not_yet_valid: { check: 'time_window', detail: 'It is dated in the future.' },
  expired: { check: 'time_window', detail: 'It is too old.' },
  replayed: { check: 'open_wait', detail: 'This exact reply was already used.' },
  no_such_wait: { check: 'open_wait', detail: 'That question is no longer open.' },
  action_not_allowed_for_wait: { check: 'open_wait', detail: 'That kind of answer does not fit this question.' },
  payload_invalid: { check: 'open_wait', detail: 'The answer is empty or too long.' },
  display_mismatch: { check: 'open_wait', detail: 'The question on the PC is not the one the phone showed.' },
  incomplete_request: { check: 'open_wait', detail: 'Part of the request was hidden, so it can only be allowed at the desk.' },
};

/** True when this page can do real signing (HTTPS or localhost). */
export function webCryptoAvailable(): boolean {
  return typeof window !== 'undefined' && !!window.crypto?.subtle;
}

export function createWebCryptoDemoCrypto(): DemoCrypto {
  const keys = new Map<string, { pair: CryptoKeyPair; jwk: PublicKeyJwk }>();

  return {
    kind: 'webcrypto',

    async createPhoneKey() {
      const pair = await generateSigningKeyPair();
      const jwk = await exportPublicJwk(pair.publicKey);
      const deviceId = uuid();
      keys.set(deviceId, { pair, jwk });
      return { deviceId, fingerprint: await fingerprint(jwk) };
    },

    digestOf: (wait) => waitDigest(wait),

    async sign(envelope: ReplyEnvelope): Promise<SignedReply> {
      const key = keys.get(envelope.device_id);
      if (!key) throw new Error('No key on this device.');
      return signEnvelope(envelope, key.pair.privateKey);
    },

    async verify(signed: SignedReply, ctx: DemoVerifyContext): Promise<CheckOutcome[]> {
      const result = await verifyReply(signed, {
        pcDeviceId: ctx.pcDeviceId,
        now: ctx.nowSeconds,
        // The pretend PC trusts exactly one phone: the one confirmed in step 1.
        trustedDevices: (id) => {
          const key = id === ctx.trustedDeviceId ? keys.get(id) : undefined;
          return key ? { jwk: key.jwk, revoked: false } : undefined;
        },
        hasSeenReplyId: (id) => ctx.seenReplyIds.includes(id),
        findOpenWait: (id) => (id === ctx.openWait.wait_event_id ? { ...ctx.openWait, incomplete: ctx.openWait.incomplete === true } : undefined),
      });
      if (result.ok) return CHECK_ORDER.map((id) => ({ id, status: 'pass' as const }));
      const failed = REASONS[result.reason];
      const at = CHECK_ORDER.indexOf(failed.check);
      return CHECK_ORDER.map((id, i) =>
        i < at ? { id, status: 'pass' as const } : i === at ? { id, status: 'fail' as const, detail: failed.detail } : { id, status: 'skipped' as const },
      );
    },
  };
}
