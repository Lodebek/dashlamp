import { afterEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeCompanion, runHook, tempDir, testPipePath } from './helpers.mjs';
import * as P from './payloads.mjs';

const HOOK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'hook.mjs');

let companion = null;
afterEach(async () => {
  await companion?.close();
  companion = null;
});

async function withAnswer(answer) {
  const pipe = testPipePath();
  companion = await fakeCompanion(pipe, answer);
  return { DASHLAMP_PIPE: pipe };
}

describe('hook.mjs output per event', () => {
  it('Stop + continue prints exactly the block decision with the reason', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'continue', text: 'Reply from Pixel: yes, do it.' }));
    const r = await runHook(HOOK, ['Stop', '--mode', 'block'], P.stop, env);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(JSON.stringify({ decision: 'block', reason: 'Reply from Pixel: yes, do it.' }));
    expect(companion.requests[0]).toMatchObject({ t: 'hook', adapter: 'claude-code', event: 'Stop', mode: 'block' });
    expect(companion.requests[0].payload).toEqual(P.stop);
  });

  it('Stop in rewake mode writes the text to stderr and exits 2', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'continue', text: 'Reply from Pixel: carry on.' }));
    const r = await runHook(HOOK, ['Stop', '--mode', 'rewake'], P.stop, env);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe('Reply from Pixel: carry on.');
    expect(companion.requests[0].mode).toBe('rewake');
  });

  it('Stop + pass prints nothing and exits 0', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'pass' }));
    const r = await runHook(HOOK, ['Stop', '--mode', 'block'], P.stop, env);
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('UserPromptSubmit + context prints hookSpecificOutput.additionalContext', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'context', text: '[Sync from DashLamp]\nRULE: x\n[End sync]' }));
    const r = await runHook(HOOK, ['UserPromptSubmit'], P.userPromptSubmit, env);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: '[Sync from DashLamp]\nRULE: x\n[End sync]' },
    });
  });

  it('SessionStart + context uses the SessionStart event name', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'context', text: 'ctx' }));
    const r = await runHook(HOOK, ['SessionStart'], P.sessionStart, env);
    expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'ctx' } });
  });

  it('PermissionRequest allow', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'permission', behavior: 'allow' }));
    const r = await runHook(HOOK, ['PermissionRequest'], P.permissionRequest, env);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
  });

  it('PermissionRequest deny carries the message', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'permission', behavior: 'deny', message: 'Not that file.' }));
    const r = await runHook(HOOK, ['PermissionRequest'], P.permissionRequest, env);
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'deny', interrupt: false, message: 'Not that file.' },
      },
    });
  });

  it('a question box arrives as a permission request: allow, with the original questions and the answers', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'answers', answers: { 'Which framework?': 'Vue' } }));
    const r = await runHook(HOOK, ['PermissionRequest'], P.askUserQuestion, env);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'allow', updatedInput: { ...P.askUserQuestion.tool_input, answers: { 'Which framework?': 'Vue' } } },
      },
    });
    expect(companion.requests[0].event).toBe('AskUserQuestion');
  });

  it('a question box answered with a plain allow (no answers) prints nothing, so the desk answers it', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'permission', behavior: 'allow' }));
    const r = await runHook(HOOK, ['PermissionRequest'], P.askUserQuestion, env);
    expect(r).toMatchObject({ code: 0, stdout: '' });
  });

  it('PreToolUse, which older installations registered for question boxes, now does nothing', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'answers', answers: { 'Which framework?': 'Vue' } }));
    for (const payload of [P.askUserQuestion, { ...P.askUserQuestion, tool_name: 'Bash' }]) {
      const r = await runHook(HOOK, ['PreToolUse'], payload, env);
      expect(r).toMatchObject({ code: 0, stdout: '' });
    }
    expect(companion.requests).toHaveLength(0);
  });

  it('Notification and SessionEnd never print anything', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'context', text: 'should not appear' }));
    const a = await runHook(HOOK, ['Notification'], P.notification, env);
    const b = await runHook(HOOK, ['SessionEnd'], P.sessionEnd, env);
    expect(a).toMatchObject({ code: 0, stdout: '' });
    expect(b).toMatchObject({ code: 0, stdout: '' });
  });
});

describe('hook.mjs finds the pipe through the state folder', () => {
  /** A state folder holding a pipe name, as the companion writes it on first start. */
  function stateWithName() {
    const home = tempDir();
    const name = `dashlamp-test-${randomBytes(16).toString('hex')}`;
    fs.writeFileSync(path.join(home, 'pipe-name.json'), JSON.stringify({ name }));
    const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(home, 'companion.sock');
    return { home, pipe };
  }

  it('reads the random name the companion stored when DASHLAMP_PIPE is not set', async () => {
    const { home, pipe } = stateWithName();
    companion = await fakeCompanion(pipe, () => ({ t: 'result', action: 'continue', text: 'go on' }));
    const r = await runHook(HOOK, ['Stop', '--mode', 'block'], P.stop, { DASHLAMP_PIPE: '', DASHLAMP_HOME: home });
    expect(JSON.parse(r.stdout)).toMatchObject({ decision: 'block' });
    expect(companion.requests).toHaveLength(1);
  });

  it.runIf(process.platform === 'win32').each([
    ['no file', null],
    ['a file that is not JSON', '{ nope'],
    ['a name that is a path', JSON.stringify({ name: '..\\..\\x' })],
    ['a name without the random part', JSON.stringify({ name: 'dashlamp-test' })],
  ])('with %s it exits 0 at once and tries no pipe', async (_label, content) => {
    const home = tempDir();
    if (content !== null) fs.writeFileSync(path.join(home, 'pipe-name.json'), content);
    const r = await runHook(HOOK, ['PermissionRequest'], P.permission, { DASHLAMP_PIPE: '', DASHLAMP_HOME: home });
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(r.ms).toBeLessThan(500);
  });
});

describe('hook.mjs fails open', () => {
  it('companion not running: exits 0 with no output, fast', async () => {
    const r = await runHook(HOOK, ['Stop', '--mode', 'block'], P.stop, { DASHLAMP_PIPE: testPipePath() });
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(r.ms).toBeLessThan(500);
  });

  it.each([
    ['an action that does not fit the event', { t: 'result', action: 'permission', behavior: 'allow' }],
    ['continue with empty text', { t: 'result', action: 'continue', text: '' }],
    ['an unknown action', { t: 'result', action: 'run_shell', cmd: 'calc.exe' }],
    ['not JSON', '{"t":"result","action":"continue","text":"half'],
    ['a JSON array', '[1,2,3]'],
  ])('answer is %s: no output, exit 0', async (_label, answer) => {
    const env = await withAnswer(() => answer);
    const r = await runHook(HOOK, ['Stop', '--mode', 'block'], P.stop, env);
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('answers that are wrong for the event never leak into another event (deny without permission event)', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'continue', text: 'x' }));
    const r = await runHook(HOOK, ['PermissionRequest'], P.permissionRequest, env);
    expect(r).toMatchObject({ code: 0, stdout: '' });
  });

  it('companion drops the connection mid-wait: exit 0, no output', async () => {
    const env = await withAnswer(() => 'close');
    const r = await runHook(HOOK, ['Stop', '--mode', 'block'], P.stop, env);
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('companion never answers: the hook gives up at --max-wait', async () => {
    const env = await withAnswer(() => 'hang');
    const r = await runHook(HOOK, ['Stop', '--mode', 'block', '--max-wait', '0.5'], P.stop, env);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(r.ms).toBeGreaterThanOrEqual(450);
    expect(r.ms).toBeLessThan(3000);
  });

  it('UserPromptSubmit gives up within its short budget even if the companion hangs', async () => {
    const env = await withAnswer(() => 'hang');
    const r = await runHook(HOOK, ['UserPromptSubmit'], P.userPromptSubmit, env);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(r.ms).toBeLessThan(5000);
  });

  it('stdin that is not JSON: exit 0, no output', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'continue', text: 'x' }));
    const r = await runHook(HOOK, ['Stop'], 'this is not json', env);
    expect(r).toMatchObject({ code: 0, stdout: '' });
  });

  it('unknown event name: exit 0, no output', async () => {
    const r = await runHook(HOOK, ['Bogus'], P.stop, { DASHLAMP_PIPE: testPipePath() });
    expect(r).toMatchObject({ code: 0, stdout: '' });
  });

  it('caps very long context so Claude Code never spills it to a file', async () => {
    const env = await withAnswer(() => ({ t: 'result', action: 'context', text: 'x'.repeat(50_000) }));
    const r = await runHook(HOOK, ['UserPromptSubmit'], P.userPromptSubmit, env);
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.additionalContext.length).toBeLessThanOrEqual(9000);
  });
});
