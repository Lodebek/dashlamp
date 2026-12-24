import os from 'node:os';
import { CloudClient, CloudError, type FetchLike } from './cloud.js';
import { checkServerUrl, updateConfig } from './config.js';
import * as C from './core.js';
import { Logger, errorCode } from './log.js';
import { statePath } from './paths.js';
import { saveCredentials } from './stores.js';

export interface PairOptions {
  home: string;
  server: string;
  /** The name the web app shows when you approve this PC. Defaults to the computer name. */
  name?: string;
  fetch?: FetchLike;
  pollIntervalMs?: number;
  /** Seconds. The server's code is valid for 10 minutes. */
  maxWaitSeconds?: number;
  print: (line: string) => void;
  /**
   * Asked once the code was approved and before anything is saved: pair with this account?
   * `accountLabel` is the server's name for the account that approved the code (an email, or a
   * user id), already reduced to one line; null if the server named none. Return true to keep
   * the token. `dashlamp pair --yes` answers yes without asking.
   */
  confirm: (accountLabel: string | null) => Promise<boolean>;
  signal?: AbortSignal;
}

export type PairResult = { ok: true; pc_device_id: string } | { ok: false; message: string };

/**
 * The pairing flow from the contract: show a code, the user approves it in the signed-in web app,
 * this PC polls until the server hands over its token once. No key or token is copied by hand.
 */
export async function pair(opts: PairOptions): Promise<PairResult> {
  const checked = checkServerUrl(opts.server);
  if (!checked.ok) return { ok: false, message: checked.message };
  const server = checked.url;
  const log = new Logger(statePath(opts.home, 'log'));
  const cloud = new CloudClient({ fetch: opts.fetch });

  const code = C.pairing.code();
  const pollSecret = C.pairing.pollSecret();
  const name = C.tidy(opts.name ?? os.hostname(), C.CAPS.deviceName) || 'My PC';
  let expiresAt: number | null;
  try {
    const r = await cloud.pairStart(server, {
      name,
      platform: process.platform,
      code_hash: await C.pairing.hash(code),
      poll_hash: await C.pairing.hash(pollSecret),
    });
    expiresAt = r.expires_at;
  } catch (e) {
    log.warn('pair_start_failed', { code: errorCode(e) });
    return { ok: false, message: `Could not reach ${server} (${errorCode(e)}).` };
  }
  log.info('pair_started');

  opts.print('');
  opts.print(`  Pairing code:  ${C.pairing.format(code)}`);
  opts.print('');
  opts.print(`  Open ${server} in a browser where you are signed in, choose "Pair a PC" and enter the code.`);
  opts.print(`  It shows this PC as "${name}". The code is valid for 10 minutes.`);
  opts.print('');
  opts.print('  Waiting for approval... (Ctrl+C to cancel)');

  const interval = opts.pollIntervalMs ?? 2000;
  const nowSec = (): number => Math.floor(Date.now() / 1000);
  const deadline = Math.min(expiresAt ?? Infinity, nowSec() + (opts.maxWaitSeconds ?? 600));
  let failures = 0;
  while (nowSec() <= deadline) {
    if (opts.signal?.aborted) return { ok: false, message: 'Cancelled.' };
    await new Promise((r) => setTimeout(r, interval));
    try {
      const r = await cloud.pairClaim(server, pollSecret);
      failures = 0;
      if (r.status === 'pending') continue;
      if (r.status === 'approved') {
        if (!r.token.startsWith('dlm_pc_')) return { ok: false, message: 'The server sent a token of the wrong kind.' };
        // Whoever approved the code gets this PC's sessions. A code read out to someone else
        // would pair this PC with their account, so show whose account it is and ask first.
        opts.print('');
        opts.print(`  The code was approved by the account: ${r.account_label ?? '(the server did not say which account)'}`);
        opts.print('  This PC will send its sessions to that account. Only continue if it is yours.');
        if (!(await opts.confirm(r.account_label))) {
          log.warn('pair_declined', { pc_device_id: r.pc_device_id });
          return {
            ok: false,
            message: `Not paired; nothing was saved. The PC "${name}" may still be listed under Devices in that account; remove it there if it is yours.`,
          };
        }
        saveCredentials(opts.home, {
          name,
          server_url: server,
          token: r.token,
          pc_device_id: r.pc_device_id,
          paired_at: nowSec(),
        });
        updateConfig(opts.home, { server_url: server });
        log.info('paired', { pc_device_id: r.pc_device_id });
        return { ok: true, pc_device_id: r.pc_device_id };
      }
      log.warn('pair_claim_status', { status: r.value });
      return { ok: false, message: `Pairing ended (${r.value}). Run dashlamp pair again.` };
    } catch (e) {
      failures++;
      if (e instanceof CloudError && e.status !== undefined && e.status >= 400 && e.status < 500 && e.status !== 429) {
        log.warn('pair_claim_refused', { code: errorCode(e) });
        return { ok: false, message: `The server refused the pairing (${e.code}). Run dashlamp pair again.` };
      }
      if (failures >= 10) return { ok: false, message: `Lost contact with ${server} (${errorCode(e)}).` };
    }
  }
  return { ok: false, message: 'The code expired before it was approved. Run dashlamp pair again.' };
}
