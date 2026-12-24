/**
 * Calls DashLamp's real hook script the way Claude Code does (the event name as an argument, the
 * payload on stdin), without a model behind it. For load: fourteen real Claude Code processes
 * would only add fourteen copies of someone else's program; what has to hold up under fourteen
 * sessions is the hook, the companion, the API and the page, and those are all real here.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../adapter-claude-code/hook.mjs');

export interface HookCall {
  done: Promise<{ code: number | null; out: string }>;
  finished: boolean;
  out: string;
  kill(): void;
}

export function hookCall(home: string, event: string, payload: object, extra: string[] = []): HookCall {
  const child = spawn(process.execPath, [HOOK, event, ...extra, '--max-wait', '600', '--dashlamp-hook'], {
    env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: '1', DASHLAMP_HOME: home, DASHLAMP_PIPE: '' },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const call: HookCall = {
    finished: false,
    out: '',
    kill: () => void child.kill(),
    done: new Promise((resolve) => {
      child.stdout.on('data', (d) => (call.out += String(d)));
      child.on('exit', (code) => {
        call.finished = true;
        resolve({ code, out: call.out });
      });
    }),
  };
  child.stdin.end(JSON.stringify(payload));
  return call;
}

/** One pretend session: started, given a prompt, and now asking a two-option question. */
export async function askingSession(home: string, name: string, question: string, options: [string, string]): Promise<{ id: string; ask: HookCall }> {
  const id = randomUUID();
  const common = { session_id: id, transcript_path: `C:\\Users\\Tester\\.claude\\projects\\x\\${id}.jsonl`, cwd: `C:\\work\\${name}` };
  await hookCall(home, 'SessionStart', { ...common, hook_event_name: 'SessionStart', source: 'startup' }).done;
  await hookCall(home, 'UserPromptSubmit', { ...common, permission_mode: 'auto', hook_event_name: 'UserPromptSubmit', prompt: `${name}: load test session` }).done;
  const ask = hookCall(home, 'PermissionRequest', {
    ...common,
    permission_mode: 'auto',
    hook_event_name: 'PermissionRequest',
    tool_name: 'AskUserQuestion',
    tool_use_id: `toolu_${id.slice(0, 8)}`,
    tool_input: { questions: [{ question, header: 'Load', options: options.map((label) => ({ label })), multiSelect: false }] },
  });
  return { id, ask };
}
