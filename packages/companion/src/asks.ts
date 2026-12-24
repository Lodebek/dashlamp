/**
 * Two requests from a trusted device (core ask.ts): end a session that a device started, and show
 * this PC's code on its screen. Everything is decided here: the signature against keys trusted on
 * this PC, the replay cache replies use, and, for an end, the process this PC launched itself. The
 * request names a session, never a process.
 */
import { unlockRefusal } from './locks.js';
import type { AskAck, AskRefusal, SignedAsk } from '@dashlamp/core';
import * as C from './core.js';
import { isPlainObject } from './fsutil.js';
import type { EndResult } from './launcher.js';
import type { Logger } from './log.js';
import { errorCode } from './log.js';
import type { ReplayCache, TrustStore } from './stores.js';

const MAX_PER_SYNC = 10;

export interface AsksHost {
  trust: TrustStore;
  replay: ReplayCache;
  log: Logger;
  now: () => number;
  /** This PC's id. Null when not paired. */
  pcId(): string | null;
  /** Ends the device-started session with this id, or says why it cannot. */
  end(sessionId: string): Promise<EndResult>;
  /** Puts this PC's code on its own screen. False where no window can be shown. */
  showCode(deviceName: string): Promise<boolean>;
  queueAck(ack: AskAck): void;
}

export class Asks {
  /** What was answered for each request id: one handed out twice does nothing twice. */
  private readonly outcomes = new Map<string, AskAck | null>();
  /** When a window was last opened for each device. */
  private readonly shown = new Map<string, number>();
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly host: AsksHost) {}

  handle(requests: readonly unknown[]): Promise<void> {
    for (const signed of requests.slice(0, MAX_PER_SYNC)) {
      const run = async (): Promise<void> => {
        try {
          await this.one(signed);
        } catch (e) {
          this.host.log.error('ask_failed', { code: errorCode(e) });
        }
      };
      this.chain = this.chain.then(run, run);
    }
    return this.chain;
  }

  private async one(signed: unknown): Promise<void> {
    const { host } = this;
    const kind = C.askKind(signed);
    const envelope = kind && isPlainObject(signed) ? (signed as Record<string, unknown>)[kind] : null;
    const requestId = isPlainObject(envelope) && C.isUuid(envelope.request_id) ? envelope.request_id : null;
    const pcId = host.pcId();
    if (!kind || !requestId || !pcId) return host.log.warn('ask_unreadable');
    if (this.outcomes.has(requestId)) {
      const known = this.outcomes.get(requestId);
      if (known) host.queueAck(known);
      return;
    }
    const ctx = {
      pcDeviceId: pcId,
      now: host.now(),
      trustedDevices: (id: string) => {
        const d = host.trust.get(id);
        return d ? { jwk: d.jwk, revoked: d.revoked === true } : undefined;
      },
      hasSeenRequestId: (id: string) => host.replay.has(id),
    };
    const checked = kind === 'end' ? await C.verifyEnd(signed, ctx) : await C.verifyShowCode(signed, ctx);
    // The device a request for the code window names, for the log: unproven until the check passes.
    const windowFor = kind === 'show_code' && isPlainObject(envelope) && C.isUuid(envelope.device_id) ? envelope.device_id : null;
    // A refusal that does not prove who asked is not remembered under the id it names.
    if (!checked.ok) return this.answer(requestId, checked.reason, false, windowFor);
    const ask = checked.ask;
    if (host.replay.corrupt) return this.answer(requestId, 'replayed', false, windowFor);
    host.replay.add(ask.request_id, ask.expires_at + C.MAX_CLOCK_SKEW_SECONDS);

    if (kind === 'end') {
      // Ending needs the unlock; showing the code on this screen gives nothing away and does not.
      if (await unlockRefusal(host.trust, ask.device_id, (signed as { proof?: unknown }).proof, host.now())) return this.answer(requestId, 'not_unlocked');
      const r = await host.end((signed as Extract<SignedAsk, { end: unknown }>).end.session_id);
      host.log.info('end_asked', { request_id: requestId, device_id: ask.device_id, result: r });
      return this.answer(requestId, r === 'ended' ? null : r === 'not_ours' ? 'not_ours' : 'end_failed');
    }
    const last = this.shown.get(ask.device_id);
    if (last !== undefined && host.now() - last < C.SHOW_CODE_EVERY_SECONDS) return this.answer(requestId, 'too_soon', true, ask.device_id);
    const opened = await host.showCode(C.plainName(host.trust.get(ask.device_id)!.name, 'paired device'));
    if (opened) {
      this.shown.set(ask.device_id, host.now());
      host.log.info('code_window_shown', { device_id: ask.device_id });
    }
    return this.answer(requestId, opened ? null : 'no_window', true, ask.device_id);
  }

  /** `windowFor`: the device whose request for the code window this answers. */
  private answer(requestId: string, reason: AskRefusal | null, remember = true, windowFor: string | null = null): void {
    const ack: AskAck = reason ? { request_id: requestId, result: 'refused', reason } : { request_id: requestId, result: 'done' };
    if (reason) this.host.log.warn('ask_refused', { request_id: requestId, reason });
    if (reason && windowFor) this.host.log.warn('code_window_refused', { device_id: windowFor, reason });
    if (remember) {
      this.outcomes.set(requestId, ack);
      if (this.outcomes.size > 200) this.outcomes.delete(this.outcomes.keys().next().value!);
    }
    this.host.queueAck(ack);
  }
}
