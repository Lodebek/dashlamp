/**
 * Antigravity's Stop payload, as its hooks page documents it (antigravity.google/docs/hooks):
 * fullyIdle false means background work is still running; continuationActive true means this turn
 * was already continued by a Stop hook, and the page warns such hooks against endless loops.
 * Real hook process, real pipe, fake cloud, real signatures.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { replyTextForAgent } from '@dashlamp/core';
import fs from 'node:fs';
import path from 'node:path';
import { AntigravityReader, antigravitySummary, antigravityTranscript } from '../src/antigravity-transcript.js';
import { hookFacts } from '../src/normalize.js';
import { ANTIGRAVITY_HOOK, cleanupTemps, runHook, sleep, tempDir, startHarness, waitFor, type Harness } from './helpers/harness.js';
import { shown } from './helpers/phone.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

function stop(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversationId: 'conv-ag-1',
    workspacePaths: ['C:\\work\\ag-project'],
    cwd: 'C:\\work\\ag-project',
    transcriptPath: 'C:\\Users\\Tester\\.gemini\\t.jsonl',
    modelName: 'gemini-3',
    lastUserInput: 'build it',
    hookEventName: 'Stop',
    executionNum: 0,
    terminationReason: 'NO_TOOL_CALL',
    fullyIdle: true,
    continuationActive: false,
    ...over,
  };
}

async function away(opts: Parameters<typeof startHarness>[0] = {}): Promise<Harness> {
  h = await startHarness(opts);
  await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
  return h;
}

describe('Antigravity Stop: what counts as waiting for the person', () => {
  it('reads fullyIdle and terminationReason; continuationActive alone changes nothing', () => {
    expect(hookFacts('antigravity', stop()).notWaiting).toBe(false);
    expect(hookFacts('antigravity', stop({ fullyIdle: undefined })).notWaiting).toBe(false);
    expect(hookFacts('antigravity', stop({ fullyIdle: false })).notWaiting).toBe(true);
    expect(hookFacts('antigravity', stop({ terminationReason: 'MAX_FORCED_INVOCATIONS', continuationActive: true, executionNum: 5 })).notWaiting).toBe(true);
    expect(hookFacts('antigravity', stop({ continuationActive: true, executionNum: 1 })).notWaiting).toBe(false);
    expect(hookFacts('antigravity', stop({ terminationReason: 'USER_CANCELED' })).deskSignal).toBe(true);
  });

  it('fullyIdle false (background work running): never held, even when away; shown read-only', async () => {
    const hh = await away();
    const r = await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop({ fullyIdle: false }), hh.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(r.ms).toBeLessThan(3000);
    const waits = hh.daemon.openWaits();
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({ kind: 'stop', answerable: false }); // recorded, so the phone can show it read-only
    expect(hh.cloudWait('stop')).toBeUndefined();
  });

  it('MAX_FORCED_INVOCATIONS (Antigravity ended at its own cap on hook continuations): never held', async () => {
    const hh = await away();
    const r = await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop({ terminationReason: 'MAX_FORCED_INVOCATIONS', continuationActive: true, executionNum: 7 }), hh.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(r.ms).toBeLessThan(3000);
    expect(hh.daemon.openWaits().every((w) => !w.answerable)).toBe(true);
  });

  it('at the desk (not away), a continuation stop is not held either', async () => {
    h = await startHarness();
    const r = await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop({ continuationActive: true, executionNum: 1 }), h.pipe);
    expect(r).toMatchObject({ code: 0, stdout: '' });
    expect(h.daemon.openWaits().every((w) => !w.answerable)).toBe(true);
  });
});

describe('Antigravity Stop with continuationActive: no loop without a person', () => {
  it('a continuation stop is offered like any other, and each continue takes a new reply signed for that stop', async () => {
    const hh = await away();
    const first = runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    const w1 = await waitFor(() => hh.cloudWait('stop'), 8000, 'the first stop');
    hh.cloud.postReply(await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(w1)) }, 'reply', { text: 'Now add tests.' })));
    expect((await first).stdout).toBe(JSON.stringify({ decision: 'continue', reason: replyTextForAgent('Pixel 9', 'Now add tests.') }));

    // Antigravity re-entered the loop; the agent stops again, marked as a continuation.
    const second = runHook(ANTIGRAVITY_HOOK, ['Stop'], stop({ continuationActive: true, executionNum: 1 }), hh.pipe);
    const w2 = await waitFor(() => {
      const w = hh.cloudWait('stop');
      return w && w.wait_event_id !== w1.wait_event_id ? w : null;
    }, 8000, 'the continuation stop to be offered');
    hh.cloud.postReply(await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(w2)) }, 'reply', { text: 'Thanks, stop there.' })));
    expect((await second).stdout).toBe(JSON.stringify({ decision: 'continue', reason: replyTextForAgent('Pixel 9', 'Thanks, stop there.') }));
  });

  it('nothing but a new signed reply continues it: a re-sent reply and a reply for the earlier stop are refused, and unanswered it ends with no output', { timeout: 30_000 }, async () => {
    const hh = await away({ config: { hold_timeouts: { stop_seconds: 4, permission_seconds: 4, question_seconds: 4 } } });
    const first = runHook(ANTIGRAVITY_HOOK, ['Stop'], stop(), hh.pipe);
    const w1 = await waitFor(() => hh.cloudWait('stop'), 8000, 'the first stop');
    const used = await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(w1)) }, 'reply', { text: 'Go on.' }));
    hh.cloud.postReply(used);
    expect(JSON.parse((await first).stdout)).toMatchObject({ decision: 'continue' });
    await waitFor(() => hh.cloud.acks.find((a) => a.reply_id === used.envelope.reply_id && a.result === 'delivered'), 5000, 'the delivered ack');

    const started = Date.now();
    const second = runHook(ANTIGRAVITY_HOOK, ['Stop'], stop({ continuationActive: true, executionNum: 1 }), hh.pipe);
    await waitFor(() => {
      const w = hh.cloudWait('stop');
      return w && w.wait_event_id !== w1.wait_event_id ? w : null;
    }, 8000, 'the continuation stop');

    // The same signed reply again (a replay), and a new one signed for the stop that is over.
    hh.cloud.postReply(used);
    const stale = await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(w1)) }, 'reply', { text: 'Go on again.' }));
    hh.cloud.postReply(stale);
    await waitFor(() => hh.cloud.acks.find((a) => a.reply_id === used.envelope.reply_id && a.result === 'rejected'), 5000, 'the replay to be refused');
    await waitFor(() => hh.cloud.acks.find((a) => a.reply_id === stale.envelope.reply_id && a.result === 'rejected'), 5000, 'the stale reply to be refused');
    expect(hh.cloud.acks.find((a) => a.reply_id === used.envelope.reply_id && a.result === 'rejected')?.reason).toBe('replayed');
    expect(hh.cloud.acks.find((a) => a.reply_id === stale.envelope.reply_id && a.result === 'rejected')?.reason).toBe('no_such_wait');

    const r = await second;
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(3500); // it waited for a person, then let the agent stop
    await sleep(50);
  });
});

describe('Antigravity rows: a title from the person\'s own words', () => {
  it('two conversations in one folder get different titles from their prompts; a later prompt does not rename', async () => {
    const hh = await away();
    const run = (over: Record<string, unknown>) => runHook(ANTIGRAVITY_HOOK, ['Stop'], stop({ fullyIdle: false, ...over }), hh.pipe);
    await run({ conversationId: 'one', lastUserInput: 'Fix the login page\nand its tests' });
    await run({ conversationId: 'two', lastUserInput: '<USER_REQUEST>\nAdd a dark theme\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>' });
    await run({ conversationId: 'one', lastUserInput: 'now ship it' });
    await run({ conversationId: 'three', lastUserInput: undefined });
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    const sessions = await waitFor(() => {
      const last = hh.cloud.syncs[hh.cloud.syncs.length - 1];
      return last && last.sessions.length === 3 ? last.sessions : null;
    }, 8000, 'three sessions');
    expect(sessions.map((x) => x.title).sort()).toEqual(['Add a dark theme', 'Fix the login page', 'ag-project']);
    expect(sessions.find((x) => x.title === 'Fix the login page')!.current_task).toBe('now ship it');
    expect(sessions.every((x) => x.adapter === 'antigravity')).toBe(true);
  });
});

describe('Antigravity transcript (invented lines in the observed shape)', () => {
  const at = '2026-12-24T10:00:00Z';
  let step = 0;
  const l = (source: string, type: string, content?: string, extra: object = {}) =>
    JSON.stringify({ step_index: step++, source, type, status: 'DONE', created_at: at, ...(content === undefined ? {} : { content }), ...extra });
  const LINES = [
    l('SYSTEM', 'CONVERSATION_HISTORY'),
    l('USER_EXPLICIT', 'USER_INPUT', '<USER_REQUEST>\nBuild the order form\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nclock\n</ADDITIONAL_METADATA>'),
    l('MODEL', 'PLANNER_RESPONSE', '', { thinking: 'SECRET THOUGHT', tool_calls: [] }),
    l('MODEL', 'RUN_COMMAND', 'RAW OUTPUT'),
    l('MODEL', 'VIEW_FILE', 'RAW OUTPUT'),
    l('SYSTEM', 'EPHEMERAL_MESSAGE', 'HIDDEN'),
    l('MODEL', 'PLANNER_RESPONSE', 'The form is in place.', { thinking: 'SECRET THOUGHT' }),
    'not json',
    l('MODEL', 'SOMETHING_NEW', 'HIDDEN'),
    l('USER_EXPLICIT', 'USER_INPUT', 'Now add a date field'),
    l('SYSTEM', 'ERROR_MESSAGE', 'RAW OUTPUT', { error: 'RAW' }),
    l('MODEL', 'PLANNER_RESPONSE', 'Added the date field.'),
    l('SYSTEM', 'CHECKPOINT', 'HIDDEN'),
  ];

  const saved: [string, string | undefined][] = [];
  function home(): { dir: string; file: string } {
    const dir = tempDir();
    for (const k of ['HOME', 'USERPROFILE']) {
      saved.push([k, process.env[k]]);
      process.env[k] = dir;
    }
    const logs = path.join(dir, '.gemini', 'antigravity', 'brain', 'conv-t', '.system_generated', 'logs');
    fs.mkdirSync(logs, { recursive: true });
    const file = path.join(logs, 'transcript.jsonl');
    fs.writeFileSync(file, LINES.join('\n') + '\n');
    return { dir, file };
  }
  afterEach(() => {
    for (const [k, v] of saved.splice(0).reverse()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('reads turns, folds tool steps, hides thinking and everything else', () => {
    const r = new AntigravityReader();
    for (const line of LINES) r.push(line);
    expect(r.turns().map((t) => [t.who, t.text, t.did])).toEqual([
      ['you', 'Build the order form', undefined],
      ['agent', 'The form is in place.', ['Ran a command', 'Read a file']],
      ['you', 'Now add a date field', undefined],
      ['agent', 'Added the date field.', ['A step failed']],
    ]);
    expect(JSON.stringify(r.turns())).not.toMatch(/SECRET THOUGHT|RAW|HIDDEN/);
  });

  it('gives the first words and the latest answer, and never an earlier turn\'s answer', async () => {
    const { file } = home();
    expect(await antigravitySummary(file)).toEqual({ first: 'Build the order form', said: 'Added the date field.' });
    fs.appendFileSync(file, l('USER_EXPLICIT', 'USER_INPUT', 'One more') + '\n');
    expect((await antigravitySummary(file)).said).toBe('');
  });

  it('opens only this conversation\'s own file inside .gemini', () => {
    const { dir, file } = home();
    expect(antigravityTranscript(file, 'conv-t')).toBe(fs.realpathSync(file));
    expect(antigravityTranscript(file, 'conv-other')).toBeNull();
    const outside = path.join(tempDir(), 'brain', 'conv-t', '.system_generated', 'logs');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'transcript.jsonl'), '{}');
    expect(antigravityTranscript(path.join(outside, 'transcript.jsonl'), 'conv-t')).toBeNull();
    fs.writeFileSync(path.join(dir, '.gemini', 'secrets.jsonl'), '{}');
    expect(antigravityTranscript(path.join(dir, '.gemini', 'secrets.jsonl'), 'conv-t')).toBeNull();
    expect(antigravityTranscript('transcript.jsonl', 'conv-t')).toBeNull();
  });

  it('a stop names the session from the first words and carries the last answer', async () => {
    const { file } = home();
    const hh = await away();
    await runHook(ANTIGRAVITY_HOOK, ['Stop'], stop({ conversationId: 'conv-t', fullyIdle: false, transcriptPath: file, lastUserInput: 'Now add a date field' }), hh.pipe);
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'sync' });
    const last = await waitFor(() => {
      const sync = hh.cloud.syncs[hh.cloud.syncs.length - 1];
      return sync && sync.waits.length === 1 ? sync : null;
    }, 8000, 'the stop');
    expect(last.sessions[0]!.title).toBe('Build the order form');
    expect(last.waits[0]!.assistant_excerpt).toBe('Added the date field.');
    expect(JSON.stringify(last)).not.toContain('transcript');
  });
});
