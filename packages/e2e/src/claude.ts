/**
 * Starts the real Claude Code program the way an editor extension does (stream JSON in and out,
 * permission prompts sent to the host) and records what it asks its host. "Claude Code asks the
 * host" is the moment an editor would show its dialog at the desk; answering here is the person
 * clicking that dialog.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

export interface HostEvent {
  at: number;
  kind: 'asked' | 'withdrawn' | 'tool_result' | 'said' | 'result';
  id?: string;
  tool?: string;
  input?: unknown;
  text?: string;
  isError?: boolean;
}

export interface ClaudeRun {
  events: HostEvent[];
  cwd: string;
  /** The program this run started (on Windows the shell around it). */
  pid: number | undefined;
  all(kind: HostEvent['kind']): HostEvent[];
  find(kind: HostEvent['kind'], n?: number): HostEvent | undefined;
  /** The desk answers: allow, as clicking the dialog would. */
  allowAtDesk(e: HostEvent, answers?: Record<string, string>): void;
  denyAtDesk(e: HostEvent, message: string): void;
  /** Types a new prompt into the session. */
  say(text: string): void;
  stop(): void;
  exited: boolean;
}

export function startClaude(cwd: string, companionHome: string, prompt: string, opts: { keepOpen?: boolean; sessionId?: string } = {}): ClaudeRun {
  const events: HostEvent[] = [];
  const child: ChildProcess = spawn(
    'claude',
    ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio', '--setting-sources', 'project', '--model', 'haiku', ...(opts.sessionId ? ['--session-id', opts.sessionId] : [])],
    { cwd, shell: true, stdio: ['pipe', 'pipe', 'ignore'], // DASHLAMP_CONNECT: this is a long-lived print-mode session; without it the hooks leave it alone.
    env: { ...process.env, DASHLAMP_HOME: companionHome, DASHLAMP_PIPE: '', DASHLAMP_CONNECT: '1' }, windowsHide: true },
  );
  const run: ClaudeRun = {
    events,
    cwd,
    pid: child.pid,
    exited: false,
    all: (kind) => events.filter((e) => e.kind === kind),
    find: (kind, n = 0) => events.filter((e) => e.kind === kind)[n],
    allowAtDesk(e, answers) {
      const input = answers ? { ...(e.input as object), answers } : e.input;
      write({ type: 'control_response', response: { subtype: 'success', request_id: e.id, response: { behavior: 'allow', updatedInput: input } } });
    },
    denyAtDesk(e, message) {
      write({ type: 'control_response', response: { subtype: 'success', request_id: e.id, response: { behavior: 'deny', message } } });
    },
    say(text) {
      write({ type: 'user', message: { role: 'user', content: text } });
    },
    stop() {
      // The whole tree this test started (shell, Claude Code, any hook still running), nothing else.
      try {
        child.stdin?.end();
        if (child.pid && !run.exited) {
          if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
          else child.kill('SIGKILL');
        }
      } catch {
        /* gone */
      }
    },
  };
  const write = (m: unknown): void => {
    try {
      child.stdin!.write(JSON.stringify(m) + '\n');
    } catch {
      /* gone */
    }
  };
  let buf = '';
  child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (d: string) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      const at = Date.now();
      if (m.type === 'control_request' && m.request?.subtype === 'can_use_tool') {
        events.push({ at, kind: 'asked', id: m.request_id, tool: m.request.tool_name, input: m.request.input });
      } else if (m.type === 'control_cancel_request') {
        events.push({ at, kind: 'withdrawn', id: m.request_id });
      } else if (m.type === 'assistant') {
        for (const c of m.message?.content ?? []) if (c.type === 'text' && c.text) events.push({ at, kind: 'said', text: c.text });
      } else if (m.type === 'user') {
        for (const c of m.message?.content ?? []) {
          if (c.type === 'tool_result') {
            events.push({ at, kind: 'tool_result', isError: !!c.is_error, text: typeof c.content === 'string' ? c.content : JSON.stringify(c.content) });
          }
        }
      } else if (m.type === 'result') {
        events.push({ at, kind: 'result', text: typeof m.result === 'string' ? m.result : '' });
        if (!opts.keepOpen) child.stdin!.end();
      }
    }
  });
  child.on('exit', () => (run.exited = true));
  run.say(prompt);
  return run;
}

export async function until<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, label: string, ms = 90_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - started > ms) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
