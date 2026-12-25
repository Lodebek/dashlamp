import { hooksStatus as claudeHooksStatus } from '@dashlamp/adapter-claude-code/install';
import { readListenerInfo } from '@dashlamp/adapter-claude-code/listener-setup';
import { hooksStatus as antigravityHooksStatus, sidecarStatus } from '@dashlamp/adapter-antigravity/install';
import { SidecarFiles } from './antigravity-sidecar.js';
import { sendCommand } from './client.js';
import { CloudClient, type FetchLike } from './cloud.js';
import { loadConfig } from './config.js';
import { MAX_CLOCK_SKEW_SECONDS } from './core.js';
import { errorCode } from './log.js';
import { runOneShot, type OneShot } from './oneshot.js';
import { loadCredentials } from './stores.js';

export interface Check {
  name: string;
  ok: boolean;
  /** Plain-language detail; null when ok needs no explanation. */
  detail: string;
  /** Not a failure, just not set up (for optional parts). */
  optional?: boolean;
}

export interface DoctorOptions {
  home: string;
  /** null: no companion has ever started with this state folder (no stored pipe name). */
  pipe: string | null;
  settingsFile?: string;
  hooksFile?: string;
  fetch?: FetchLike;
  nodeVersion?: string;
  /** Runs Claude Code once by itself with the installed hooks. Tests give their own. */
  oneShot?: OneShot;
}

async function oneShotCheck(run: OneShot, settingsFile: string): Promise<Check> {
  const name = 'Other tools that start Claude by themselves still finish normally';
  const r = await run(settingsFile);
  const took = `${(r.ms / 1000).toFixed(1)} s`;
  if (r.outcome === 'ok') return { name, ok: true, detail: `A one-off Claude run with the hooks finished in ${took}.` };
  if (r.outcome === 'hung') {
    return {
      name,
      ok: false,
      detail: `A one-off Claude run with the hooks was still going after ${took} and was stopped. Run: dashlamp install-hooks. If it still fails, run: dashlamp uninstall-hooks`,
    };
  }
  return { name, ok: false, optional: true, detail: `Could not check: Claude Code did not answer (${r.why}).` };
}

export async function doctor(opts: DoctorOptions): Promise<Check[]> {
  const checks: Check[] = [];
  const version = opts.nodeVersion ?? process.versions.node;
  const major = Number(version.split('.')[0]);
  checks.push({
    name: 'Node.js 22 or newer',
    ok: major >= 22,
    detail: major >= 22 ? `Node ${version}` : `Node ${version} is too old; install Node 22 or newer.`,
  });

  try {
    if (opts.pipe === null) throw new Error('no pipe name yet');
    const r = await sendCommand(opts.pipe, { t: 'cmd', cmd: 'status' }, 3000);
    checks.push({ name: 'Companion running', ok: r.ok, detail: r.ok ? `Listening on ${opts.pipe}` : 'It answered with an error.' });
  } catch {
    checks.push({ name: 'Companion running', ok: false, detail: 'Not running. Start it with: dashlamp start' });
  }

  const creds = loadCredentials(opts.home);
  checks.push({
    name: 'Paired with a server',
    ok: creds !== null,
    detail: creds ? `PC ${creds.pc_device_id} on ${creds.server_url}` : 'Not paired. Run: dashlamp pair --server <url>',
  });

  const server = creds?.server_url ?? loadConfig(opts.home).config.server_url;
  const cloud = new CloudClient({ fetch: opts.fetch, timeoutMs: 8000 });
  if (server) {
    try {
      const h = await cloud.health(server);
      checks.push({
        name: 'Server reachable',
        ok: h.ok,
        detail: h.ok ? `${server} answered in ${h.ms} ms` : `${server} answered, but not with success.`,
      });
    } catch (e) {
      checks.push({ name: 'Server reachable', ok: false, detail: `${server} did not answer (${errorCode(e)}).` });
    }
  } else {
    checks.push({ name: 'Server reachable', ok: false, detail: 'No server set. Run: dashlamp pair --server <url>' });
  }

  if (creds) {
    try {
      // Reading the reply queue changes nothing on the server (replies stay until acknowledged).
      const r = await cloud.replies(creds.server_url, creds.token);
      if (r.server_time === null) {
        checks.push({ name: 'Clock in step with the server', ok: false, detail: 'The server did not send its time.' });
      } else {
        const skew = r.server_time - Math.floor(Date.now() / 1000);
        const ok = Math.abs(skew) <= MAX_CLOCK_SKEW_SECONDS;
        checks.push({
          name: 'Clock in step with the server',
          ok,
          detail: ok
            ? `Off by ${skew} s`
            : `This PC's clock is off by ${skew} s; replies may be refused. Turn on automatic time in Windows settings.`,
        });
      }
    } catch (e) {
      checks.push({ name: 'Clock in step with the server', ok: false, detail: `Could not check (${errorCode(e)}). Is the PC token still valid?` });
    }
  }

  try {
    const h = claudeHooksStatus(opts.settingsFile ? { settingsFile: opts.settingsFile } : {});
    checks.push({
      name: 'Claude Code hooks installed',
      ok: h.installed,
      detail: h.installed
        ? `${h.settingsFile} (Stop hook: ${h.stopMode})`
        : `Not installed in ${h.settingsFile}. Run: dashlamp install-hooks`,
    });
    if (h.installed) {
      checks.push(await oneShotCheck(opts.oneShot ?? runOneShot, h.settingsFile));
      const info = readListenerInfo(opts.home);
      const kinds = { exe: 'a small compiled program (about 5 MB per open session)', sh: 'a small shell script', node: 'a Node script (about 44 MB per open session)' } as Record<string, string>;
      checks.push(
        h.listener
          ? {
              name: 'Standing listener',
              ok: true,
              detail: `Open sessions stay reachable from your phone. In use: ${info ? (kinds[info.kind] ?? info.kind) : 'listener registered'}${info?.reason ? `. Why not a lighter one: ${info.reason}` : ''}`,
            }
          : {
              name: 'Standing listener',
              ok: false,
              // Only the rewake strategy installs it; the others hold the Stop hook instead.
              optional: h.stopMode !== 'rewake' && !h.oneHourWait,
              detail: h.oneHourWait
                ? 'The old one-hour wait is installed: a question can be answered from the phone for under an hour, and not after DashLamp restarts. Run: dashlamp install-hooks'
                : 'Not installed. Run: dashlamp install-hooks',
            },
      );
    }
  } catch (e) {
    checks.push({ name: 'Claude Code hooks installed', ok: false, detail: (e as Error).message });
  }

  try {
    const a = antigravityHooksStatus(opts.hooksFile ? { hooksFile: opts.hooksFile } : {});
    checks.push({
      name: 'Antigravity hooks installed',
      ok: a.installed,
      optional: true,
      detail: a.installed ? a.hooksFile : `Not installed (optional). Run: dashlamp install-hooks --antigravity`,
    });
  } catch (e) {
    checks.push({ name: 'Antigravity hooks installed', ok: false, optional: true, detail: (e as Error).message });
  }

  const sidecar = 'Antigravity reply sidecar';
  try {
    const s = sidecarStatus(opts.hooksFile ? { hooksFile: opts.hooksFile } : {});
    const beat = new SidecarFiles(opts.home).beat();
    const detail = !s.installed
      ? 'Not installed (optional). Run: dashlamp install-hooks --antigravity'
      : !s.enabled
        ? 'Installed, but turned off. Turn on "DashLamp replies" on the Automations page in Antigravity.'
        : !beat
          ? 'Installed and enabled, but not running. Restart the Antigravity app.'
          : !beat.ready
            ? 'Installed, enabled and running, but it cannot find agentapi, so replies go through the Stop hook as before.'
            : beat.failing
              ? 'Installed, enabled and running, but the last send failed, so replies go through the Stop hook for now.'
              : null;
    checks.push({ name: sidecar, ok: detail === null, optional: true, detail: detail ?? 'Installed, enabled and running.' });
  } catch (e) {
    checks.push({ name: sidecar, ok: false, optional: true, detail: (e as Error).message });
  }

  return checks;
}
