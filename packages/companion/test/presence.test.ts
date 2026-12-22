import { afterEach, describe, expect, it } from 'vitest';
import { replyTextForAgent } from '@dashlamp/core';
import type { PresenceProbe } from '../src/presence.js';
import { CLAUDE_HOOK, cleanupTemps, hookRequest, runHook, sleep, startHarness, waitFor, type Harness } from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';
import { shown } from './helpers/phone.js';

/**
 * A question box or a permission prompt is in two places at once. Claude Code starts the
 * PermissionRequest hook and shows its own dialog at the desk at the same moment, takes whichever
 * answers first and closes the other. So the companion always holds the hook (the phone can
 * answer) and never has to guess where the person is. test/real-claude.test.ts checks the Claude
 * Code half of this against the real program.
 */

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

const A = claudePayloads('11111111-1111-4111-8111-111111111111', 'C:\\work\\alpha');
const B = claudePayloads('22222222-2222-4222-8222-222222222222', 'C:\\work\\beta');

/** What the PC can see of the person, set by the test. */
class FakePresence implements PresenceProbe {
  idleMs = 0; // hands on the PC
  known = true;
  start(): void {}
  stop(): void {}
  snapshot() {
    return this.known ? { idleMs: this.idleMs, at: Date.now() } : null;
  }
}

async function harness(presence: FakePresence, config: Record<string, unknown> = {}): Promise<Harness> {
  h = await startHarness({ presence, config });
  return h;
}

const pending = async (p: Promise<unknown>, ms = 150): Promise<boolean> => {
  let done = false;
  void p.then(() => (done = true));
  await sleep(ms);
  return !done;
};

const answerable = (h: Harness, kind: string): boolean => !!h.cloud.lastSync?.waits.some((w) => w.answerable && w.kind === kind);

describe('a question or a permission prompt: at the desk and in the queue at once', () => {
  it('asked seconds after a prompt, person still at the PC: it is in the queue and the phone answers it', async () => {
    const h = await harness(new FakePresence());
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('Ask me which colour I prefer'), h.pipe);
    expect(((await h.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as { away?: boolean }).away).toBe(false);

    const hook = runHook(CLAUDE_HOOK, ['PermissionRequest'], A.question, h.pipe);
    const wait = await waitFor(() => h.cloudWait('question'), 8000, 'the question to reach the queue');
    expect(h.cloud.lastSync!.sessions.find((s) => s.session_id === wait.session_id)!.status).toBe('QUESTION');
    expect(await pending(hook)).toBe(true);

    const qs = wait.detail.questions!;
    const env = h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'question_answer', {
      answers: { [qs[0]!.question]: 'Vue', [qs[1]!.question]: 'Router' },
    });
    h.cloud.postReply(await h.phone.sign(env));
    const out = JSON.parse((await hook).stdout).hookSpecificOutput;
    expect(out.hookEventName).toBe('PermissionRequest');
    expect(out.decision.behavior).toBe('allow');
    expect(out.decision.updatedInput.answers).toEqual({ 'Which framework?': 'Vue', 'Which extras?': 'Router' });
    expect(out.decision.updatedInput.questions).toEqual(A.question.tool_input.questions);
  });

  it('a permission prompt is held the same way, hands on the PC or not, away or not', async () => {
    const eyes = new FakePresence();
    const h = await harness(eyes);
    const hook = runHook(CLAUDE_HOOK, ['PermissionRequest'], A.permission, h.pipe);
    await waitFor(() => h.cloudWait('permission'), 8000, 'the permission to reach the queue');
    expect(await pending(hook)).toBe(true);
    eyes.idleMs = 0; // typing, clicking, in any window
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], B.prompt('carry on with beta'), h.pipe);
    await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: false });
    expect(await pending(hook, 300)).toBe(true); // none of that takes it from the phone
    expect(answerable(h, 'permission')).toBe(true);
  });

  it('answered at the desk first: Claude Code stops the hook, the queue drops it, the session is working again', async () => {
    const h = await harness(new FakePresence());
    const hook = hookRequest(h.pipe, { t: 'hook', adapter: 'claude-code', event: 'AskUserQuestion', payload: A.question });
    const wait = await waitFor(() => h.cloudWait('question'), 8000, 'the question to reach the queue');
    hook.close(); // what the companion sees when Claude Code ends the hook process
    await waitFor(() => h.cloud.lastSync && !answerable(h, 'question'), 5000, 'the queue to drop it');
    await waitFor(() => h.cloud.lastSync!.sessions.find((s) => s.session_id === wait.session_id)?.status === 'WORKING', 5000, 'the status');
  });

  it('where the PC cannot tell whether anyone is there, it is held all the same', async () => {
    const eyes = new FakePresence();
    eyes.known = false;
    const h = await harness(eyes);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('hello'), h.pipe);
    const hook = runHook(CLAUDE_HOOK, ['PermissionRequest'], A.permission, h.pipe);
    await waitFor(() => h.cloudWait('permission'));
    expect(await pending(hook)).toBe(true);
  });

  it('share_at_desk off: at the desk nothing is held or sent; when away it is, and coming back lets go of it', async () => {
    const h = await harness(new FakePresence(), { share_at_desk: false });
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('hello'), h.pipe);
    expect(await runHook(CLAUDE_HOOK, ['PermissionRequest'], A.permission, h.pipe)).toMatchObject({ code: 0, stdout: '' });
    expect(h.daemon.openWaits().filter((w) => w.answerable)).toHaveLength(0);

    await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const hook = runHook(CLAUDE_HOOK, ['PermissionRequest'], A.permission, h.pipe);
    await waitFor(() => h.cloudWait('permission'));
    await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: false });
    expect(await hook).toMatchObject({ code: 0, stdout: '' });
  });

  it('with no phone that could answer, the hook lets go at once', async () => {
    h = await startHarness({ presence: new FakePresence(), trustPhone: false });
    expect(await runHook(CLAUDE_HOOK, ['PermissionRequest'], A.question, h.pipe)).toMatchObject({ code: 0, stdout: '' });
  });
});

describe('sharing while at the desk (the default)', () => {
  it('a plain stop reaches the queue and can be answered from the phone without being away', async () => {
    const h = await harness(new FakePresence(), { stop_strategy: 'rewake' });
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], A.prompt('Ask me which colour I prefer'), h.pipe);
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'rewake'], A.stop('Red or blue?'), h.pipe);
    const wait = await waitFor(() => h.cloudWait('stop'), 8000, 'the stop to reach the queue');
    expect(h.cloud.lastSync!.away).toBe(false); // sent although the person is at the PC
    h.cloud.postReply(await h.phone.sign(h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'reply', { text: 'blue' })));
    const r = await hook;
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(replyTextForAgent('Pixel 9', 'blue'));
  });

  it('touching the keyboard or mouse counts as being at the PC; leaving it alone turns away on', async () => {
    let now = 1_800_000_000_000;
    const eyes = new FakePresence();
    eyes.snapshot = () => ({ idleMs: eyes.idleMs, at: now });
    h = await startHarness({ presence: eyes, clock: () => now });
    const away = async (): Promise<boolean> =>
      ((await h!.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as unknown as { away: boolean }).away;

    now += 10 * 60_000; // ten minutes since the last prompt, but the mouse is moving
    eyes.idleMs = 500;
    await sleep(80);
    expect(await away()).toBe(false);

    now += 4 * 60_000; // four more minutes pass
    eyes.idleMs = 4 * 60_000; // and nothing is touched in them
    await sleep(80);
    expect(await away()).toBe(true);
  });
});
