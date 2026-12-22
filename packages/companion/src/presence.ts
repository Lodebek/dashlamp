import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Whether the person is at this PC, as far as it can tell: how long since the keyboard or mouse
 * was last touched. Claude Code tells hooks nothing about presence, so the companion looks for
 * itself. This decides one thing only: whether the PC reports "away" (which the phone uses to
 * decide whether to buzz). It does not decide where a question can be answered: a question box or
 * a permission prompt shows at the desk and in the queue at the same time, and either can answer.
 *
 * Nothing else is read: no window titles, no keys, no pointer position.
 */
export interface PresenceSnapshot {
  /** Milliseconds since the last keyboard or mouse input, when the snapshot was taken. */
  idleMs: number;
  /** Clock time (ms) at which the snapshot was taken. */
  at: number;
}

export interface PresenceProbe {
  start(): void;
  stop(): void;
  /** The newest snapshot, or null if this PC cannot tell (not Windows, or the probe is not running). */
  snapshot(): PresenceSnapshot | null;
}

/** A probe that never knows. The companion then falls back to "time since the last prompt". */
export const NO_PRESENCE: PresenceProbe = { start() {}, stop() {}, snapshot: () => null };

/** Snapshots older than this are treated as "cannot tell" (the helper process died or hung). */
export const PRESENCE_STALE_MS = 10_000;

/**
 * The script the Windows helper runs: one line a second, the idle time in milliseconds.
 * It exits by itself when the companion (its parent) is gone, so it cannot be left running.
 */
function windowsScript(parentPid: number): string {
  return `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class DashLampPresence {
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO p);
  [DllImport("kernel32.dll")] static extern uint GetTickCount();
  public static uint IdleMs() {
    var l = new LASTINPUTINFO(); l.cbSize = 8; GetLastInputInfo(ref l);
    return unchecked(GetTickCount() - l.dwTime);
  }
}
"@
while ($true) {
  if (-not (Get-Process -Id ${parentPid} -ErrorAction SilentlyContinue)) { exit 0 }
  [Console]::Out.WriteLine([DashLampPresence]::IdleMs())
  Start-Sleep -Milliseconds 1000
}
`;
}

/** Reads the idle time on Windows through one long-lived helper. */
export class WindowsPresenceProbe implements PresenceProbe {
  private child: ChildProcess | null = null;
  private latest: PresenceSnapshot | null = null;
  private buf = '';
  private stopped = false;
  private restarts = 0;

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly onProblem: (what: string) => void = () => {},
  ) {}

  start(): void {
    if (this.child || this.stopped) return;
    const encoded = Buffer.from(windowsScript(process.pid), 'utf16le').toString('base64');
    let child: ChildProcess;
    try {
      child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      this.onProblem('presence_helper_failed_to_start');
      return;
    }
    this.child = child;
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.read(chunk));
    child.on('error', () => this.ended(child));
    child.on('exit', () => this.ended(child));
  }

  private read(chunk: string): void {
    this.buf += chunk;
    if (this.buf.length > 4096) this.buf = this.buf.slice(-1024);
    for (;;) {
      const nl = this.buf.indexOf('\n');
      if (nl === -1) return;
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!/^\d{1,12}$/.test(line)) continue;
      this.latest = { idleMs: Number(line), at: this.clock() };
    }
  }

  private ended(child: ChildProcess): void {
    if (this.child !== child) return;
    this.child = null;
    this.latest = null;
    if (this.stopped) return;
    // Try again a few times, spaced out; after that this PC "cannot tell" and the fallback applies.
    if (this.restarts >= 3) return this.onProblem('presence_helper_gave_up');
    this.restarts++;
    setTimeout(() => this.start(), 5000 * this.restarts).unref();
  }

  stop(): void {
    this.stopped = true;
    const child = this.child;
    this.child = null;
    this.latest = null;
    try {
      child?.kill();
    } catch {
      /* already gone */
    }
  }

  snapshot(): PresenceSnapshot | null {
    const s = this.latest;
    if (!s || this.clock() - s.at > PRESENCE_STALE_MS) return null;
    return s;
  }
}

export function defaultPresenceProbe(clock: () => number, onProblem: (what: string) => void): PresenceProbe {
  return process.platform === 'win32' ? new WindowsPresenceProbe(clock, onProblem) : NO_PRESENCE;
}
