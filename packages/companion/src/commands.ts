import {
  hooksStatus as claudeHooksStatus,
  installHooks as installClaude,
  uninstallHooks as uninstallClaude,
  STRATEGIES,
} from '@dashlamp/adapter-claude-code/install';
import {
  installHooks as installAntigravity,
  uninstallHooks as uninstallAntigravity,
  installSidecar,
  uninstallSidecar,
} from '@dashlamp/adapter-antigravity/install';
import { prepareListener, writeListenerInfo, type PreparedListener } from '@dashlamp/adapter-claude-code/listener-setup';
import type { CompanionCommand } from '@dashlamp/core';
import { NotRunningError, sendCommand } from './client.js';
import { checkServerUrl, loadConfig, updateConfig, type StopStrategy } from './config.js';
import { Daemon } from './daemon.js';
import { addFolder, checkFolder, loadFolders, removeFolder } from './folders.js';
import { defaultLauncher, defaultNotifier } from './launcher.js';
import { seenFolders } from './starts.js';
import nodePath from 'node:path';
import os from 'node:os';
import { defaultCodeWindow, defaultPhoneConfirm } from './confirm.js';
import { defaultPresenceProbe } from './presence.js';
import { doctor } from './doctor.js';
import type { OneShot } from './oneshot.js';
import { oneLine } from './core.js';
import { pair } from './pair.js';
import { ensurePipePath, FILES, pipePath, stateDir } from './paths.js';
import { loadPcKeys } from './pckeys.js';
import { autostartState, isRunning, setAutostart, startDetached, stopRunning } from './background.js';
import { adopt, programFiles, settle } from './layout.js';
import { loadCache, loadCredentials } from './stores.js';

/**
 * The standing listener for this PC (see the adapter's listener folder): compiled here on Windows,
 * the sh script elsewhere, the Node script when neither is possible. Undefined only if even the
 * Node one could not be put in place; the hooks are then written as before.
 */
function listenerFor(home: string): PreparedListener | undefined {
  try {
    const l = prepareListener({ home, ...(programFiles().listenerDir ? { sourceDir: programFiles().listenerDir as string } : {}) });
    writeListenerInfo(home, l);
    return l;
  } catch {
    return undefined;
  }
}

const HELP = `dashlamp: answer the AI agents at your desk from your phone.

  dashlamp setup --server <url> [--name <pc name>]  Everything in one go: pair, add the hooks, start in the
                                                   background, start at sign-in. Asks before each step.
  dashlamp pair --server <url> [--name <pc name>] [--yes]   Pair this PC with your account
                                                   (--yes: accept the approving account without asking)
  dashlamp start [--verbose]                       Run the companion (keep this window open)
  dashlamp start --detach                          Run it in the background, with no window
  dashlamp autostart on|off|status                 Start it each time you sign in to Windows
  dashlamp stop                                    Stop the running companion
  dashlamp status                                  What the companion is doing
  dashlamp away on|off                             Say you are away / back at the desk
  dashlamp phones                                  Phones on your account, with fingerprints
  dashlamp trust <fingerprint>                     Trust a phone after comparing its fingerprint
  dashlamp fingerprint                             This computer's code, to compare on your devices
  dashlamp untrust <device_id>                     Stop trusting a phone (its lock goes with it)
  dashlamp sync                                    Sync with the server now
  dashlamp folders add <folder>                    Let your trusted devices start a session in this folder
  dashlamp folders list                            The folders your devices can start a session in
  dashlamp folders remove <folder or name>         Stop offering a folder
  dashlamp doctor [--settings-file <path>] [--hooks-file <path>]   Check the setup
  dashlamp install-hooks [--strategy <s>] [--settings-file <path>] [--shell-form] [--antigravity [--hooks-file <path>]]
  dashlamp uninstall-hooks [--settings-file <path>] [--antigravity [--hooks-file <path>]]

  Stop strategies: block-when-away (default), block-always, rewake.
  Default files: ~/.claude/settings.json (Claude Code), ~/.gemini/config/hooks.json (Antigravity).
  State folder: DASHLAMP_HOME, or ~/.dashlamp. Pipe: DASHLAMP_PIPE overrides the default.
  Add --json for machine-readable output.`;

interface Args {
  positional: string[];
  flags: Record<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      const boolean = ['json', 'antigravity', 'help', 'shell-form', 'verbose', 'yes', 'detach'].includes(key);
      if (!boolean && next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function str(v: string | true | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

export interface CliIO {
  out: (line: string) => void;
  err: (line: string) => void;
  env: NodeJS.ProcessEnv;
  /** Asks a question and resolves with the typed line. Absent: nothing can be asked (no terminal). */
  ask?: (question: string) => Promise<string>;
  /** For doctor's self-test; the real one starts Claude Code. */
  oneShot?: OneShot;
}

/** Reads one line from the terminal. Only offered when stdin is a terminal. */
async function askTerminal(question: string): Promise<string> {
  const readline = await import('node:readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

const defaultIO: CliIO = {
  out: (l) => process.stdout.write(l + '\n'),
  err: (l) => process.stderr.write(l + '\n'),
  env: process.env,
  ...(process.stdin.isTTY ? { ask: askTerminal } : {}),
};

/** Runs one CLI command. Returns the exit code. `start` resolves only when the daemon stops. */
export async function runCli(argv: string[], io: CliIO = defaultIO): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  const cmd = positional[0];
  const env = { ...io.env };
  if (typeof flags.home === 'string') env.DASHLAMP_HOME = flags.home;
  const home = stateDir(env);
  const pipe = pipePath(env);
  const json = flags.json === true;

  const talk = async (c: CompanionCommand): Promise<number> => {
    if (pipe === null) {
      io.err(new NotRunningError().message);
      return 1;
    }
    try {
      const r = await sendCommand(pipe, c);
      if (json) io.out(JSON.stringify(r));
      if (!r.ok) {
        if (!json) io.err(line(r.message, 400));
        return 1;
      }
      if (!json) printResult(c, r as unknown as Record<string, unknown>, io);
      return 0;
    } catch (e) {
      io.err(e instanceof NotRunningError ? e.message : `Could not talk to the companion: ${(e as Error).message}`);
      return 1;
    }
  };

  switch (cmd) {
    case undefined:
    case 'help':
      io.out(HELP);
      return 0;

    case 'fingerprint': {
      const keys = await loadPcKeys(home);
      if (!keys) {
        io.err(`This computer's keys cannot be read (${FILES.pcKeys} in ${home}).`);
        return 1;
      }
      io.out(json ? JSON.stringify({ code: keys.code }) : `This computer's code: ${keys.code}`);
      return 0;
    }
    case 'start': {
      if (flags.detach === true) {
        // A packaged copy run from npm's cache starts the installed copy, never itself.
        if (settle(home).changed && (await isRunning(env))) await stopRunning(env);
        const r = await startDetached(home, env);
        (r.ok ? io.out : io.err)(r.message);
        return r.ok ? 0 : 1;
      }
      let startPipe: string;
      try {
        startPipe = ensurePipePath(env);
      } catch (e) {
        io.err(`Could not set up the local pipe: ${(e as Error).message}`);
        return 1;
      }
      // The probe reports its own trouble into the companion's log through the daemon it serves.
      let daemonRef: Daemon | null = null;
      const presence = defaultPresenceProbe(Date.now, (what) => daemonRef?.log.warn(what));
      const platform = { home, listenerDir: programFiles().listenerDir };
      const daemon = new Daemon({
        home,
        pipe: startPipe,
        echoLog: flags.verbose === true,
        presence,
        confirmPhone: defaultPhoneConfirm(),
        showCode: defaultCodeWindow(),
        launcher: defaultLauncher(platform),
        notify: defaultNotifier(platform),
      });
      daemonRef = daemon;
      try {
        await daemon.start();
      } catch (e) {
        io.err((e as Error).message);
        return 1;
      }
      io.out(`DashLamp companion running (strategy: ${daemon.config.stop_strategy}). Pipe: ${startPipe}`);
      io.out('Leave this window open. Ctrl+C stops it; waiting agents are let go first.');
      await new Promise<void>((resolve) => {
        const shutdown = (): void => {
          void daemon.stop().then(resolve);
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
        const poll = setInterval(() => {
          if (!daemon.running) {
            clearInterval(poll);
            resolve();
          }
        }, 250);
      });
      io.out('Stopped.');
      return 0;
    }

    case 'stop':
      return talk({ t: 'cmd', cmd: 'shutdown' });
    case 'status':
      return talk({ t: 'cmd', cmd: 'status' });
    case 'away': {
      const v = positional[1];
      if (v !== 'on' && v !== 'off') {
        io.err('Use: dashlamp away on   or   dashlamp away off');
        return 1;
      }
      return talk({ t: 'cmd', cmd: 'away', on: v === 'on' });
    }
    case 'phones':
      return talk({ t: 'cmd', cmd: 'phones' });
    case 'trust': {
      const fp = positional.slice(1).join('');
      if (!fp) {
        io.err('Use: dashlamp trust <fingerprint shown on the phone>');
        return 1;
      }
      return talk({ t: 'cmd', cmd: 'trust', fingerprint: fp });
    }
    case 'untrust': {
      const id = positional[1];
      if (!id) {
        io.err('Use: dashlamp untrust <device_id>   (see dashlamp phones)');
        return 1;
      }
      return talk({ t: 'cmd', cmd: 'untrust', device_id: id });
    }
    case 'sync':
      return talk({ t: 'cmd', cmd: 'sync' });

    case 'folders': {
      const what = positional[1] ?? 'list';
      const target = positional.slice(2).join(' ');
      if (what === 'list') {
        const folders = loadFolders(home);
        if (json) io.out(JSON.stringify(folders));
        else if (folders.length === 0) io.out('No folders are offered, so your devices cannot start a session here. Add one with: dashlamp folders add <folder>');
        else {
          io.out('Your trusted devices can start a session in these folders:');
          for (const f of folders) io.out(`  ${line(f.label, 80)}  ${line(f.path, 400)}`);
        }
        return 0;
      }
      if ((what !== 'add' && what !== 'remove') || !target) {
        io.err('Use: dashlamp folders add <folder>   or   dashlamp folders list   or   dashlamp folders remove <folder>');
        return 1;
      }
      if (what === 'remove') {
        if (!removeFolder(home, target)) {
          io.err('That folder is not in the list. See: dashlamp folders list');
          return 1;
        }
        io.out('Removed. Your devices can no longer start a session there.');
        return 0;
      }
      const r = addFolder(home, nodePath.resolve(target));
      if (!r.ok) {
        io.err(`Not added. ${line(r.message, 500)}`);
        return 1;
      }
      io.out(r.already ? `Already offered: ${line(r.folder.path, 400)}` : `Added. Your trusted devices can now start a session in "${line(r.folder.label, 80)}".`);
      io.out('If Claude has never been used in this folder, it may ask at this computer whether you trust it.');
      return 0;
    }

    case 'pair': {
      const server = str(flags.server) ?? loadConfig(home).config.server_url;
      if (!server) {
        io.err('Use: dashlamp pair --server https://your-dashlamp-site');
        return 1;
      }
      const ac = new AbortController();
      const onInt = (): void => ac.abort();
      process.once('SIGINT', onInt);
      const confirm = async (): Promise<boolean> => {
        if (flags.yes === true) return true;
        if (!io.ask) {
          io.err('  Cannot ask for confirmation here (no terminal). Run it again in a terminal, or add --yes to accept.');
          return false;
        }
        const answer = await io.ask('  Pair this PC with that account? [y/N] ');
        return /^\s*y(es)?\s*$/i.test(answer);
      };
      const r = await pair({ home, server, name: str(flags.name), print: io.out, confirm, signal: ac.signal });
      process.off('SIGINT', onInt);
      if (!r.ok) {
        io.err(r.message);
        return 1;
      }
      io.out(`Paired. This PC is ${line(r.pc_device_id)}.`);
      io.out('Next: on your phone, open the web app and choose "Pair this device", then run dashlamp trust <fingerprint>.');
      return 0;
    }

    case 'autostart': {
      const v = positional[1] ?? 'status';
      if (v !== 'on' && v !== 'off' && v !== 'status') {
        io.err('Use: dashlamp autostart on   or   dashlamp autostart off   or   dashlamp autostart status');
        return 1;
      }
      // The state folder goes into the sign-in command only when the person chose one themselves.
      const opts = { key: str(flags['run-key']), home: typeof flags.home === 'string' || io.env.DASHLAMP_HOME ? home : undefined };
      try {
        if (v === 'on') settle(home);
        else adopt(home);
        const st = v === 'status' ? autostartState(opts) : setAutostart(v === 'on', opts);
        if (json) io.out(JSON.stringify(st));
        else if (!st.supported) io.out('Start at sign-in is only built for Windows so far. On this system, add "dashlamp start --detach" to your own login items.');
        else if (st.command === null) io.out('Start at sign-in: off.');
        else io.out(st.current ? 'Start at sign-in: on.' : `Start at sign-in: on, but it points at another copy of DashLamp (${line(st.command, 200)}). Run "dashlamp autostart on" to point it here.`);
        // Where it is not built, "on" cannot be done and fails; "off" and "status" have nothing to undo.
        return st.supported || v !== 'on' ? 0 : 1;
      } catch (e) {
        io.err((e as Error).message);
        return 1;
      }
    }

    case 'setup': {
      const yes = flags.yes === true;
      if (!yes && !io.ask) {
        io.err('Setup asks before each step, so it needs a terminal. Run it in one, or add --yes to accept every step.');
        return 1;
      }
      const agree = async (question: string): Promise<boolean> => yes || /^\s*y(es)?\s*$/i.test(await io.ask!(`${question} [y/N] `));
      const later: string[] = [];
      // Run from npm's cache (npx), the program first keeps a copy of itself in the state folder:
      // the hooks, the background process and start at sign-in all point at that copy.
      let copy: ReturnType<typeof settle>;
      try {
        copy = settle(home);
      } catch (e) {
        io.err(`Could not keep a copy of DashLamp in ${home}: ${(e as Error).message}`);
        return 1;
      }
      io.out('DashLamp setup. Four steps; each says what it changes and asks first.');
      if (copy.files.dir !== null) io.out(`The program is kept in ${copy.files.dir}.`);
      io.out('');

      // 1. Pair this PC with the account.
      let creds = loadCredentials(home);
      if (creds) {
        io.out(`1/4  This PC is already paired with ${line(creds.server_url)}.`);
      } else {
        const server = str(flags.server) ?? loadConfig(home).config.server_url;
        if (!server) {
          io.err('Use: dashlamp setup --server https://your-dashlamp-site');
          return 1;
        }
        io.out(`1/4  Pairing this PC with ${line(server)}.`);
        const ac = new AbortController();
        const onInt = (): void => ac.abort();
        process.once('SIGINT', onInt);
        const r = await pair({ home, server, name: str(flags.name), print: io.out, confirm: () => agree('  Pair this PC with that account?'), signal: ac.signal });
        process.off('SIGINT', onInt);
        if (!r.ok) {
          io.err(r.message);
          return 1;
        }
        creds = loadCredentials(home);
        io.out('     Paired.');
      }

      // 2. The hooks that tell DashLamp what Claude Code sessions are doing.
      const settingsFile = str(flags['settings-file']);
      const strategy = (str(flags.strategy) ?? 'rewake') as StopStrategy;
      if (!(STRATEGIES as readonly string[]).includes(strategy)) {
        io.err(`Unknown strategy "${strategy}". Use block-when-away, block-always or rewake.`);
        return 1;
      }
      try {
        const h = claudeHooksStatus(settingsFile ? { settingsFile } : {});
        if (h.installed && copy.files.dir === null) {
          io.out(`2/4  Claude Code hooks are already in ${h.settingsFile}.`);
        } else if (h.installed) {
          // Already agreed to once. Entries that point at another copy of the program (npm's cache,
          // a checkout) are moved to the installed copy.
          const r = installClaude({ settingsFile, strategy: h.stopMode === 'rewake' ? 'rewake' : loadConfig(home).config.stop_strategy, form: 'exec', hookPath: programFiles().claudeHook, listener: listenerFor(home) });
          io.out(r.changed ? `2/4  Claude Code hooks in ${h.settingsFile} now point at this copy of DashLamp.${r.backupPath ? ` Backup: ${r.backupPath}` : ''}` : `2/4  Claude Code hooks are already in ${h.settingsFile}.`);
        } else if (await agree(`2/4  Add DashLamp's hooks to ${h.settingsFile}? New Claude Code sessions on this PC will then report to DashLamp. A backup of the file is kept.`)) {
          const r = installClaude({ settingsFile, strategy, form: 'exec', hookPath: programFiles().claudeHook, listener: listenerFor(home) });
          updateConfig(home, { stop_strategy: strategy });
          io.out(`     Hooks added.${r.backupPath ? ` Backup: ${r.backupPath}` : ''} Sessions that are already open keep running without them until restarted.`);
        } else {
          io.out('     Skipped.');
          later.push('dashlamp install-hooks --strategy rewake');
        }
      } catch (e) {
        io.err(`     Could not add the hooks: ${(e as Error).message}`);
        later.push('dashlamp install-hooks --strategy rewake');
      }

      // 3. Run in the background. A companion still running an older copy is replaced.
      if (copy.changed && (await isRunning(env))) await stopRunning(env);
      const started = await startDetached(home, env);
      io.out(`3/4  ${started.message}`);
      if (!started.ok) later.push('dashlamp start --detach');

      // 4. Start again at each sign-in.
      const auto = { key: str(flags['run-key']), home: typeof flags.home === 'string' || io.env.DASHLAMP_HOME ? home : undefined };
      try {
        const st = autostartState(auto);
        if (!st.supported) {
          io.out('4/4  Start at sign-in is only built for Windows so far. Add "dashlamp start --detach" to your own login items.');
        } else if (st.current) {
          io.out('4/4  DashLamp already starts when you sign in.');
        } else if (await agree('4/4  Start DashLamp each time you sign in to Windows? It shows under Startup apps in Task Manager, where you can switch it off.')) {
          setAutostart(true, auto);
          io.out('     It will start at sign-in.');
        } else {
          io.out('     Skipped.');
          later.push('dashlamp autostart on');
        }
      } catch (e) {
        io.err(`     Could not set start at sign-in: ${(e as Error).message}`);
        later.push('dashlamp autostart on');
      }

      // Optional: folders a device may start a session in. Each is asked, and only a typed yes counts.
      if (io.ask && !yes) {
        const offered = new Set(loadFolders(home).map((f) => f.path.toLowerCase()));
        const cached = loadCache(home).sessions.map((s) => s.folder).filter((f): f is string => !!f);
        const claudeDir = io.env.CLAUDE_CONFIG_DIR || nodePath.join(io.env.USERPROFILE ?? io.env.HOME ?? os.homedir(), '.claude');
        const candidates = (await seenFolders(cached, claudeDir)).filter((f) => !offered.has(f.toLowerCase()) && checkFolder(f).ok);
        if (candidates.length > 0) {
          io.out('');
          io.out('Starting a session from your phone: choose the folders your trusted devices may start one in. Enter means no.');
          for (const f of candidates) {
            if (!/^\s*y(es)?\s*$/i.test(await io.ask(`  Offer ${line(f, 300)}? [y/N] `))) continue;
            const r = addFolder(home, f);
            io.out(r.ok ? '     Offered.' : `     Not added. ${line(r.message, 500)}`);
          }
        }
      }

      io.out('');
      if (later.length) {
        io.out('Left for later:');
        for (const l of later) io.out(`  ${l}`);
        io.out('');
      }
      io.out(`Next, on your phone: open ${line(creds?.server_url ?? 'your DashLamp site')}/app/devices and press "Pair this device".`);
      io.out('A box will open on this PC asking "Is this device yours?". Press Yes if the two codes match.');
      return started.ok ? 0 : 1;
    }

    case 'doctor': {
      const checks = await doctor({ home, pipe, oneShot: io.oneShot, settingsFile: str(flags['settings-file']), hooksFile: str(flags['hooks-file']) });
      if (json) io.out(JSON.stringify(checks));
      else for (const c of checks) io.out(`${c.ok ? ' ok ' : c.optional ? ' -- ' : 'FAIL'}  ${c.name}: ${c.detail}`);
      return checks.every((c) => c.ok || c.optional) ? 0 : 1;
    }

    case 'install-hooks': {
      const strategy = (str(flags.strategy) ?? loadConfig(home).config.stop_strategy) as StopStrategy;
      if (!(STRATEGIES as readonly string[]).includes(strategy)) {
        io.err(`Unknown strategy "${strategy}". Use block-when-away, block-always or rewake.`);
        return 1;
      }
      try {
        settle(home);
        const r = installClaude({
          settingsFile: str(flags['settings-file']),
          strategy,
          form: flags['shell-form'] === true ? 'shell' : 'exec',
          hookPath: programFiles().claudeHook,
          listener: listenerFor(home),
        });
        const previous = loadConfig(home).config.stop_strategy;
        updateConfig(home, { stop_strategy: strategy });
        io.out(r.changed ? `Claude Code hooks installed in ${r.settingsFile}.` : `Claude Code hooks already up to date in ${r.settingsFile}.`);
        if (r.backupPath) io.out(`Backup of the previous file: ${r.backupPath}`);
        io.out(`Stop strategy: ${strategy}. New Claude Code sessions pick this up; restart open ones to be sure.`);
        // A running companion reads its config at start only.
        if (previous !== strategy) io.out('The strategy changed. If the companion is running, restart it: dashlamp stop, then dashlamp start.');
        if (flags.antigravity === true) {
          const a = installAntigravity({ hooksFile: str(flags['hooks-file']), hookPath: programFiles().antigravityHook });
          io.out(a.changed ? `Antigravity hooks installed in ${a.hooksFile}.` : `Antigravity hooks already up to date in ${a.hooksFile}.`);
          if (a.wrappers.length > 0) io.out(`Antigravity runs them through these files (Windows): ${a.wrappers.join(', ')}`);
          if (a.backupPath) io.out(`Backup of the previous file: ${a.backupPath}`);
          const side = installSidecar({
            hooksFile: str(flags['hooks-file']),
            sidecarPath: programFiles().antigravitySidecar,
            ...(nodePath.resolve(home) !== nodePath.join(os.homedir(), '.dashlamp') ? { stateHome: nodePath.resolve(home) } : {}),
          });
          io.out(side.changed ? `Antigravity reply sidecar installed: ${side.sidecarFile}` : `Antigravity reply sidecar already up to date: ${side.sidecarFile}`);
          if (side.backupPath) io.out(`Backup of the previous file: ${side.backupPath}`);
          io.out(side.enabled ? 'Restart the Antigravity app to start it.' : `It is turned off in ${side.configFile}. Turn on "DashLamp replies" on the Automations page in Antigravity to use it.`);
        }
        return 0;
      } catch (e) {
        io.err((e as Error).message);
        return 1;
      }
    }

    case 'uninstall-hooks': {
      try {
        const r = uninstallClaude({ settingsFile: str(flags['settings-file']) });
        io.out(r.changed ? `Removed ${r.removed} DashLamp hook(s) from ${r.settingsFile}.` : `No DashLamp hooks in ${r.settingsFile}.`);
        if (r.backupPath) io.out(`Backup of the previous file: ${r.backupPath}`);
        if (flags.antigravity === true) {
          const a = uninstallAntigravity({ hooksFile: str(flags['hooks-file']) });
          io.out(a.changed ? `Removed the DashLamp entry from ${a.hooksFile}.` : `No DashLamp entry in ${a.hooksFile}.`);
          if (a.removedWrappers.length > 0) io.out(`Removed ${a.removedWrappers.length} wrapper file(s): ${a.removedWrappers.join(', ')}`);
          const side = uninstallSidecar({ hooksFile: str(flags['hooks-file']) });
          io.out(side.changed ? `Removed the DashLamp reply sidecar (${side.sidecarFile}).` : 'No DashLamp reply sidecar to remove.');
          if (side.backupPath) io.out(`Backup of the previous file: ${side.backupPath}`);
        }
        return 0;
      } catch (e) {
        io.err((e as Error).message);
        return 1;
      }
    }

    default:
      io.err(`Unknown command "${cmd}".`);
      io.out(HELP);
      return 1;
  }
}

function when(sec: unknown): string {
  if (typeof sec !== 'number') return 'never';
  const ago = Math.max(0, Math.floor(Date.now() / 1000) - sec);
  return ago < 60 ? `${ago} s ago` : ago < 3600 ? `${Math.floor(ago / 60)} min ago` : `${Math.floor(ago / 3600)} h ago`;
}

/**
 * One line for the terminal. Phone names come from the server, and titles and errors pass through
 * the daemon; none of them may print a line of its own (a fake "trusted" row, say).
 */
function line(v: unknown, cap = 200): string {
  return typeof v === 'string' ? oneLine(v, cap) : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

function printResult(c: CompanionCommand, r: Record<string, unknown>, io: CliIO): void {
  switch (c.cmd) {
    case 'status': {
      io.out(`Away: ${r.away ? `yes (${line(r.away_reason)})` : 'no, at the desk'}`);
      io.out(`Paired: ${r.paired ? `yes, ${line(r.server_url)}` : 'no (dashlamp pair --server <url>)'}`);
      io.out(`Stop strategy: ${line(r.stop_strategy)}. Listening for replies: ${r.listening ? 'yes' : 'no'}.`);
      // How changes are noticed. The counter costs the server's database nothing; polling keeps it awake.
      if (r.reply_path === 'counter') io.out('Noticing changes: through the change counter (the server database is left alone while nothing changes).');
      else if (r.change_counter_problem) io.out(`Noticing changes: by asking the server directly. The change counter is not in use (${line(r.change_counter_problem)}); it is tried again in half an hour.`);
      else if (r.paired) io.out('Noticing changes: by asking the server directly.');
      io.out(`Last sync: ${when(r.last_sync_at)}${r.last_sync_error ? ` (last attempt failed: ${line(r.last_sync_error)})` : ''}`);
      io.out(`Trusted phones: ${line(r.trusted_phones)}`);
      io.out(r.conversations_shared === false ? 'Conversations: not shared (turned off on this PC).' : 'Conversations: sealed for your trusted devices on request.');
      const am = r.amberlight as { state?: string; sessions?: number; tabs?: number } | undefined;
      if (am?.state === 'off') io.out('Amberlight: not read (turned off on this PC).');
      else if (am?.state === 'not_found') io.out('Amberlight: not found on this PC.');
      else if (am?.state === 'on') {
        const n = Number(am.sessions ?? 0);
        const t = Number(am.tabs ?? 0);
        io.out(
          n + t === 0
            ? 'Amberlight: found, and it sees nothing besides what DashLamp tracks itself.'
            : `Amberlight: also listing ${n} session${n === 1 ? '' : 's'} and ${t} browser tab${t === 1 ? '' : 's'} it sees.`,
        );
      }
      const sessions = (r.sessions as { title: string; status: string; adapter: string; seen_by_amberlight?: boolean }[]) ?? [];
      io.out(sessions.length ? 'Sessions:' : 'Sessions: none yet');
      for (const s of sessions) io.out(`  ${line(s.status).padEnd(10)} ${line(s.title)}  (${line(s.adapter)}${s.seen_by_amberlight ? ', seen by Amberlight' : ''})`);
      const waits = (r.waits as { kind: string; answerable: boolean }[]) ?? [];
      if (waits.length) {
        io.out(`Waiting: ${waits.filter((w) => w.answerable).length} answerable, ${waits.filter((w) => !w.answerable).length} shown only`);
      }
      return;
    }
    case 'away':
      io.out(r.away ? 'Away. Replies from trusted phones will be accepted.' : 'Back at the desk. Waiting agents were let go.');
      return;
    case 'phones': {
      const phones = (r.phones as { device_id: string; name: string; fingerprint: string; trusted: boolean; revoked: boolean; server_fingerprint_matches: boolean | null; lock?: boolean }[]) ?? [];
      if (!phones.length) {
        io.out('No phones yet. On the phone, open the web app and choose "Pair this device", then run dashlamp sync.');
        return;
      }
      for (const p of phones) {
        const state = p.revoked ? 'revoked' : p.trusted ? 'trusted' : 'NOT trusted';
        io.out(`${line(p.fingerprint)}  ${state.padEnd(11)} ${line(p.name, 60)}  (${line(p.device_id)})`);
        if (p.lock && !p.revoked) io.out('    Fingerprint or face lock on: this computer only takes what it sends with a recent unlock.');
        if (p.server_fingerprint_matches === false) io.out('    Warning: the server showed a different fingerprint for this key.');
      }
      io.out('Trust a phone only after checking its fingerprint matches the one on its own screen.');
      return;
    }
    case 'trust': {
      const p = r.phone as { name: string; fingerprint: string };
      io.out(`Trusted "${line(p.name, 60)}" (${line(p.fingerprint)}). Replies signed on it will now be accepted.`);
      return;
    }
    case 'untrust':
      io.out('Done. Replies from that phone will be refused, and its lock here went with it.');
      return;
    case 'sync':
      io.out(`Synced. ${r.replies} repl${r.replies === 1 ? 'y' : 'ies'} received.`);
      return;
    case 'shutdown':
      io.out('Stopping the companion.');
      return;
  }
}
