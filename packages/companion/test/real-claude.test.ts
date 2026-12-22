/**
 * The real Claude Code program, the real hook script and the companion, with a test phone.
 *
 * Runs only on request, because it needs Claude Code installed and signed in and spends a few
 * small model calls:
 *
 *   DASHLAMP_REAL_CLAUDE=1 npx vitest run test/real-claude.test.ts
 *
 * This test plays the editor: it starts Claude Code the way an editor extension does (stream JSON,
 * permission prompts sent to the host) and records what Claude Code asks it. "Claude Code asks the
 * host" is the moment the editor would show its dialog at the desk.
 *
 * What it establishes, and what the product is built on:
 *   1. Claude Code asks the host and starts the PermissionRequest hook at the same moment, so a
 *      question box or a permission prompt is at the desk and in the queue at once.
 *   2. When the phone answers first, Claude Code takes the answer and withdraws its request to
 *      the host (the dialog at the desk closes).
 *   3. When the desk answers first, Claude Code stops the hook, and the queue drops the item.
 *
 * It uses a private companion with a fake cloud, so nothing appears in anyone's real queue.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installHooks } from '../../adapter-claude-code/install.mjs';
import { CLAUDE_HOOK, cleanupTemps, startHarness, tempDir, waitFor, type Harness } from './helpers/harness.js';
import { shown } from './helpers/phone.js';

const ON = process.env.DASHLAMP_REAL_CLAUDE === '1';

interface HostEvent {
  at: number;
  kind: 'asked' | 'withdrawn' | 'tool_result' | 'result';
  id?: string;
  tool?: string;
  input?: unknown;
  text?: string;
  isError?: boolean;
}

/** Starts Claude Code as an editor would and records what it asks its host. */
function startClaude(cwd: string, pipe: string, prompt: string) {
  const events: HostEvent[] = [];
  const child: ChildProcess = spawn(
    'claude',
    ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio', '--setting-sources', 'project', '--model', 'haiku'],
    { cwd, shell: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, DASHLAMP_PIPE: pipe }, windowsHide: true },
  );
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
      } else if (m.type === 'user') {
        for (const c of m.message?.content ?? []) {
          if (c.type === 'tool_result') {
            events.push({ at, kind: 'tool_result', isError: !!c.is_error, text: typeof c.content === 'string' ? c.content : JSON.stringify(c.content) });
          }
        }
      } else if (m.type === 'result') {
        events.push({ at, kind: 'result' });
        child.stdin!.end();
      }
    }
  });
  child.stdin!.write(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');
  return {
    events,
    find: (kind: HostEvent['kind']) => events.find((e) => e.kind === kind),
    /** The desk answers: allow, as clicking the dialog would. */
    allowAtDesk(e: HostEvent): void {
      child.stdin!.write(
        JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: e.id, response: { behavior: 'allow', updatedInput: e.input } } }) + '\n',
      );
    },
    stop(): void {
      try {
        child.kill();
      } catch {
        /* gone */
      }
    },
  };
}

let h: Harness | null = null;
let claude: ReturnType<typeof startClaude> | null = null;
afterEach(async () => {
  claude?.stop();
  claude = null;
  await h?.stop();
  h = null;
  cleanupTemps();
});

/** A scratch project with DashLamp's hooks installed exactly as `dashlamp install-hooks` writes them. */
function project(): string {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, '.claude'));
  installHooks({ settingsFile: path.join(dir, '.claude', 'settings.json'), hookPath: CLAUDE_HOOK, strategy: 'rewake' });
  return dir;
}

const LONG = 90_000;

describe.skipIf(!ON)('real Claude Code: the desk and the phone are asked at once', () => {
  it(
    'a question box: shown at the desk and in the queue together; the phone answers, the desk dialog is withdrawn',
    async () => {
      h = await startHarness();
      const hh = h;
      claude = startClaude(project(), hh.pipe, 'Use the AskUserQuestion tool to ask me which colour I prefer, with exactly two options, Red and Blue. After I answer, reply with only the colour I chose.');
      const c = claude;

      const asked = await waitFor(() => c.find('asked'), LONG, 'Claude Code to ask the host (the desk dialog)');
      expect(asked.tool).toBe('AskUserQuestion');
      const wait = await waitFor(() => hh.cloudWait('question'), LONG, 'the question to reach the queue');
      expect(c.find('withdrawn')).toBeUndefined(); // both are open now

      const q = wait.detail.questions![0]!;
      const pick = q.options.find((o) => /blue/i.test(o.label))!.label;
      hh.cloud.postReply(
        await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(wait)) }, 'question_answer', { answers: { [q.question]: pick } })),
      );

      const withdrawn = await waitFor(() => c.find('withdrawn'), LONG, 'Claude Code to withdraw the desk dialog');
      expect(withdrawn.id).toBe(asked.id);
      const result = await waitFor(() => c.find('tool_result'), LONG, 'the answer to reach the agent');
      expect(result.isError).toBe(false);
      expect(result.text).toContain(pick);
    },
    LONG * 3,
  );

  it(
    'a permission prompt: the phone allows it, the tool runs, the desk dialog is withdrawn',
    async () => {
      h = await startHarness();
      const hh = h;
      const dir = project();
      claude = startClaude(dir, hh.pipe, 'Use the Write tool to create a file named hello.txt containing the word hi. Do nothing else.');
      const c = claude;

      const asked = await waitFor(() => c.find('asked'), LONG, 'Claude Code to ask the host');
      const wait = await waitFor(() => hh.cloudWait('permission'), LONG, 'the permission to reach the queue');
      hh.cloud.postReply(await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(wait)) }, 'permission_allow')));

      expect((await waitFor(() => c.find('withdrawn'), LONG, 'the desk dialog to be withdrawn')).id).toBe(asked.id);
      await waitFor(() => fs.existsSync(path.join(dir, 'hello.txt')), LONG, 'the file to be written');
    },
    LONG * 3,
  );

  it(
    'answered at the desk first: the tool runs, Claude Code stops the hook, the queue drops the item',
    async () => {
      h = await startHarness();
      const hh = h;
      const dir = project();
      claude = startClaude(dir, hh.pipe, 'Use the Write tool to create a file named hello.txt containing the word hi. Do nothing else.');
      const c = claude;

      const asked = await waitFor(() => c.find('asked'), LONG, 'Claude Code to ask the host');
      await waitFor(() => hh.cloudWait('permission'), LONG, 'the permission to reach the queue');
      c.allowAtDesk(asked);

      await waitFor(() => fs.existsSync(path.join(dir, 'hello.txt')), LONG, 'the file to be written');
      await waitFor(() => hh.cloud.lastSync && !hh.cloud.lastSync.waits.some((w) => w.answerable && w.kind === 'permission'), LONG, 'the queue to drop it');
      expect(c.find('withdrawn')).toBeUndefined();
    },
    LONG * 3,
  );
});
