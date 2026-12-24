/**
 * The check behind /demo/proof, running in the visitor's browser. Nothing here talks to a server.
 *
 * "Your phone" signs with a key made in this tab and thrown away with it. The pretend computer checks
 * each answer with `verifyReply` and `waitDigest` from packages/core: the same functions the program
 * on a real computer runs. A break-in to the servers is a reply that names your phone but was signed
 * with some other key.
 */
import { exportPublicJwk, generateSigningKeyPair, signEnvelope, verifyReply, waitDigest, type SignedReply, type WaitSnapshot } from '@/lib/core';

const PC_ID = '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e01';

export function proofWait(openedAt: number): WaitSnapshot {
  return {
    wait_event_id: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4ea9',
    session_id: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e0a',
    kind: 'permission',
    answerable: true,
    assistant_excerpt: 'Send the report to the team?',
    detail: { tool: 'Send', summary: 'Send the report to the team' },
    redactions: [],
    incomplete: false,
    opened_at: openedAt,
  };
}

export interface Proof {
  /** An Allow signed with a key this computer never trusted. True if it was accepted. */
  fromOurServers(): Promise<boolean>;
  /** The same Allow from the trusted phone. */
  fromYourPhone(): Promise<boolean>;
}

export async function createProof(now: () => number = () => Math.floor(Date.now() / 1000)): Promise<Proof> {
  const phone = await generateSigningKeyPair();
  const stranger = await generateSigningKeyPair();
  const trusted = await exportPublicJwk(phone.publicKey);
  const deviceId = crypto.randomUUID();
  const wait = proofWait(now() - 60);
  const seen = new Set<string>();

  const allow = async (key: CryptoKey): Promise<SignedReply> =>
    signEnvelope(
      {
        v: 1,
        reply_id: crypto.randomUUID(),
        device_id: deviceId,
        pc_device_id: PC_ID,
        session_id: wait.session_id,
        wait_event_id: wait.wait_event_id,
        wait_digest: await waitDigest(wait),
        action: 'permission_allow',
        payload: {},
        issued_at: now(),
        expires_at: now() + 600,
      },
      key,
    );

  const receive = async (signed: SignedReply): Promise<boolean> => {
    const result = await verifyReply(signed, {
      pcDeviceId: PC_ID,
      now: now(),
      trustedDevices: (id) => (id === deviceId ? { jwk: trusted, revoked: false } : undefined),
      hasSeenReplyId: (id) => seen.has(id),
      findOpenWait: (id) => (id === wait.wait_event_id ? wait : undefined),
    });
    if (result.ok) seen.add(signed.envelope.reply_id);
    return result.ok;
  };

  return {
    fromOurServers: async () => receive(await allow(stranger.privateKey)),
    fromYourPhone: async () => receive(await allow(phone.privateKey)),
  };
}
