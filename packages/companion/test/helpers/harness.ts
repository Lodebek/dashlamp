import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HookRequest, HookResult, WaitKind, WaitSnapshot } from '@dashlamp/core';
import { DEFAULT_CONFIG, type CompanionConfig } from '../../src/config.js';
import { Daemon } from '../../src/daemon.js';
import type { PresenceProbe } from '../../src/presence.js';
import type { PhoneConfirm } from '../../src/confirm.js';
import { ensurePipePath } from '../../src/paths.js';
import { TrustStore, saveCredentials } from '../../src/stores.js';
import { FakeCloud } from './fakeCloud.js';
import { FakePhone } from './phone.js';

export const CLAUDE_HOOK = fileURLToPath(new URL('../../../adapter-claude-code/hook.mjs', import.meta.url));
export const ANTIGRAVITY_HOOK = fileURLToPath(new URL('../../../adapter-antigravity/hook.mjs', import.meta.url));

const temps: string[] = [];

export function tempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dashlamp-companion-'));
  temps.push(d);
  return d;
}

export function cleanupTemps(): void {
  for (const d of temps.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* Windows may still hold a handle for a moment; the OS temp cleaner gets it later. */
    }
  }
}

export function testPipe(home: string): string {
  const id = randomBytes(6).toString('hex');
  return process.platform === 'win32' ? `\\\\.\\pipe\\dashlamp-test-${id}` : path.join(home, `t-${id}.sock`);
}

export function waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 8000, label = 'condition'): Promise<T> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = (): void => {
      let v: T | undefined | null | false;
      try {
        v = fn();
      } catch (e) {
        return reject(e);
      }
      if (v) return resolve(v);
      if (Date.now() - started > timeoutMs) return reject(new Error(`Timed out waiting for ${label}`));
      setTimeout(check, 10);
    };
    check();
  });
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface HarnessOptions {
  config?: Partial<CompanionConfig>;
  paired?: boolean;
  trustPhone?: boolean;
  showCode?: (deviceName: string, pcCode: string) => Promise<boolean>;
  clock?: () => number;
  /** Listen where `dashlamp start` would (the stored random name), instead of a test pipe. */
  realPipe?: boolean;
  /** What the PC can tell about where the person is. Default: cannot tell. */
  presence?: PresenceProbe;
  /** Stands in for the "Is this device yours?" box on the PC's screen. Default: no box. */
  confirmPhone?: PhoneConfirm;
  /** The server offers the change counter (as the real one does). Default: an older server without it. */
  counter?: boolean;
  /** Stands in for the program that opens a session's window. Default: none. */
  launcher?: NonNullable<ConstructorParameters<typeof Daemon>[0]['launcher']>;
  notify?: NonNullable<ConstructorParameters<typeof Daemon>[0]['notify']>;
  watch?: NonNullable<ConstructorParameters<typeof Daemon>[0]['watch']>;
  /** Status folders of Amberlight to read, and timings. Default: none. */
  amberlight?: NonNullable<ConstructorParameters<typeof Daemon>[0]['amberlight']>;
}

export interface Harness {
  home: string;
  pipe: string;
  cloud: FakeCloud;
  phone: FakePhone;
  daemon: Daemon;
  /** The phone's view: the newest answerable wait of this kind the server was told about. */
  cloudWait(kind: WaitKind): WaitSnapshot | undefined;
  stop(): Promise<void>;
}

/** Fast timings for tests; everything else as shipped. */
export const TEST_CONFIG: Partial<CompanionConfig> = {
  poll_interval_seconds: 0.05,
  heartbeat_seconds: 60,
};

export async function startHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const home = tempDir();
  const pipe = opts.realPipe ? ensurePipePath({ DASHLAMP_HOME: home }) : testPipe(home);
  const cloud = await new FakeCloud().start();
  cloud.counter = opts.counter ?? false;
  const phone = await new FakePhone('Pixel 9').init();
  cloud.phones = [phone.listing()];
  const config: CompanionConfig = {
    ...DEFAULT_CONFIG,
    ...TEST_CONFIG,
    ...opts.config,
    hold_timeouts: { ...DEFAULT_CONFIG.hold_timeouts, ...opts.config?.hold_timeouts },
  };
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(config));
  if (opts.paired !== false) {
    saveCredentials(home, {
      server_url: cloud.url,
      token: cloud.token,
      pc_device_id: cloud.pcDeviceId,
      paired_at: Math.floor(Date.now() / 1000),
    });
  }
  if (opts.trustPhone !== false) {
    new TrustStore(home).trust({
      device_id: phone.deviceId,
      name: phone.name,
      jwk: phone.jwk,
      fingerprint: phone.fingerprint,
      trusted_at: Math.floor(Date.now() / 1000),
    });
  }
  const daemon = new Daemon({
    home,
    pipe,
    tickMs: 20,
    syncDebounceMs: 5,
    ...(opts.clock ? { clock: opts.clock } : {}),
    ...(opts.presence ? { presence: opts.presence } : {}),
    ...(opts.confirmPhone ? { confirmPhone: opts.confirmPhone } : {}),
    ...(opts.watch ? { watch: opts.watch } : {}),
    ...(opts.launcher ? { launcher: opts.launcher } : {}),
    ...(opts.showCode ? { showCode: opts.showCode } : {}),
    ...(opts.notify ? { notify: opts.notify } : {}),
    ...(opts.amberlight ? { amberlight: opts.amberlight } : {}),
  });
  await daemon.start();
  return {
    home,
    pipe,
    cloud,
    phone,
    daemon,
    cloudWait: (kind) => {
      for (let i = cloud.syncs.length - 1; i >= 0; i--) {
        const w = cloud.syncs[i]!.waits.find((x) => x.kind === kind && x.answerable);
        if (w) return w;
      }
      return undefined;
    },
    stop: async () => {
      await daemon.stop();
      await cloud.stop();
    },
  };
}

/** Speaks the pipe protocol like a hook would, in-process. */
export function hookRequest(pipe: string, req: HookRequest): { result: Promise<HookResult | null>; close: () => void } {
  const sock = net.createConnection(pipe);
  const result = new Promise<HookResult | null>((resolve) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(JSON.stringify(req) + '\n'));
    sock.on('data', (c: string) => {
      buf += c;
      const nl = buf.indexOf('\n');
      if (nl !== -1) resolve(JSON.parse(buf.slice(0, nl)) as HookResult);
    });
    sock.on('error', () => resolve(null));
    sock.on('close', () => resolve(null));
  });
  return { result, close: () => sock.destroy() };
}

export interface HookRun {
  code: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

/** Runs a real hook script as a child process, as the agent would. */
export function runHook(
  script: string,
  args: string[],
  payload: unknown,
  pipe: string | { env: NodeJS.ProcessEnv },
  onSpawn?: (kill: () => void) => void,
): Promise<HookRun> {
  return new Promise((resolve) => {
    const started = Date.now();
    // A state folder of its own: a hook must never write into this person's real one.
    const base = { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: '1', DASHLAMP_HOME: tempDir() };
    const env = typeof pipe === 'string' ? { ...base, DASHLAMP_PIPE: pipe } : { ...base, DASHLAMP_PIPE: '', ...pipe.env };
    const child = spawn(process.execPath, [script, ...args], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => (stdout += d));
    child.stderr.on('data', (d: string) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr, ms: Date.now() - started }));
    onSpawn?.(() => child.kill());
    child.stdin.end(JSON.stringify(payload));
  });
}
