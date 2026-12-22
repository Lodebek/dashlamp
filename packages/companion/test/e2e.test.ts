import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { replyTextForAgent } from '@dashlamp/core';
import { runCli } from '../src/commands.js';
import { typedPart } from '../src/daemon.js';
import { loadCredentials } from '../src/stores.js';
import { FakeCloud } from './helpers/fakeCloud.js';
import {
  ANTIGRAVITY_HOOK,
  CLAUDE_HOOK,
  cleanupTemps,
  runHook,
  startHarness,
  tempDir,
  waitFor,
  type Harness,
} from './helpers/harness.js';
import { claudePayloads } from './helpers/payloads.js';
import { shown } from './helpers/phone.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.stop();
  h = null;
  cleanupTemps();
});

const P = claudePayloads();

async function awayHarness(): Promise<Harness> {
  h = await startHarness();
  await h.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
  return h;
}

describe('end to end: real hook process, real pipe, fake cloud, real signatures', () => {
  it('Stop: a signed reply from the phone makes the hook print the exact continue JSON', async () => {
    const h = await awayHarness();
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Billing is refactored. Should I also update the tests?'), h.pipe);

    const wait = await waitFor(() => h.cloudWait('stop'), 8000, 'the wait to reach the cloud');
    expect(wait.assistant_excerpt).toBe('Billing is refactored. Should I also update the tests?');
    const session = h.cloud.lastSync!.sessions.find((s) => s.session_id === wait.session_id)!;
    expect(session.status).toBe('NEEDS_YOU');
    expect(session.project_slug).toBe('demo-project');

    const text = 'Yes, update the invoice tests too.';
    const env = h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'reply', { text });
    h.cloud.postReply(await h.phone.sign(env));

    const r = await hook;
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toBe(JSON.stringify({ decision: 'block', reason: replyTextForAgent('Pixel 9', text) }));
    expect(r.stdout).toContain('Reply from Pixel 9 (signed on the user');

    await waitFor(() => h.cloud.acks.find((a) => a.reply_id === env.reply_id), 5000, 'the delivered ack');
    expect(h.cloud.acks.find((a) => a.reply_id === env.reply_id)).toEqual({ reply_id: env.reply_id, result: 'delivered' });
    expect(h.cloud.pending).toHaveLength(0);
  });

  it('Stop in rewake mode: the background hook exits 2 with the reply on stderr', async () => {
    const h = await awayHarness();
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'rewake'], P.stop('Done.'), h.pipe);
    const wait = await waitFor(() => h.cloudWait('stop'));
    h.cloud.postReply(await h.phone.sign(h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'reply', { text: 'Now deploy.' })));
    const r = await hook;
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(replyTextForAgent('Pixel 9', 'Now deploy.'));
  });

  it('the prompt a wake causes is the phone reply, not the user back at the desk', async () => {
    // Seen in the VS Code panel: about 100 ms after a background-wake reply is handed over, the
    // session reports a prompt. Treating that as desk activity kept the next question off the phone.
    const h = await awayHarness();
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'rewake'], P.stop('Red or blue?'), h.pipe);
    const first = await waitFor(() => h.cloudWait('stop'));
    h.cloud.postReply(await h.phone.sign(h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(first)) }, 'reply', { text: 'blue' })));
    expect((await hook).code).toBe(2);

    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt(replyTextForAgent('Pixel 9', 'blue')), h.pipe);
    const status = (await h.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as { away?: boolean; sessions?: { title: string }[] };
    expect(status.away).toBe(true);
    expect(status.sessions?.[0]?.title).not.toContain('blue'); // the reply did not become the title

    // The session's next question still reaches the phone and can be answered.
    const next = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'rewake'], P.stop('Blue it is. Light or dark blue?'), h.pipe);
    const second = await waitFor(() => {
      const w = h.cloudWait('stop');
      return w && w.wait_event_id !== first.wait_event_id ? w : null;
    });
    expect(second.assistant_excerpt).toBe('Blue it is. Light or dark blue?');
    h.cloud.postReply(await h.phone.sign(h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(second)) }, 'reply', { text: 'dark' })));
    expect((await next).stderr).toBe(replyTextForAgent('Pixel 9', 'dark'));

    // Only one prompt is excused per reply: the one after the wake's own prompt is a person typing.
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('wake prompt for the second reply'), h.pipe);
    await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('I am back, carry on'), h.pipe);
    const after = (await h.daemon.handleCommand({ t: 'cmd', cmd: 'status' })) as { away?: boolean };
    expect(after.away).toBe(false);
  });

  it('a title comes from what the person typed, not from blocks an editor adds around it', () => {
    expect(typedPart('<browser_instruction># Claude in Chrome browser automation\nlots of text\n</browser_instruction>\nAsk me which colour I prefer')).toBe(
      'Ask me which colour I prefer',
    );
    expect(typedPart('<system-reminder>a</system-reminder><ide_selection file="x">b</ide_selection>  Fix the build  ')).toBe('Fix the build');
    expect(typedPart('Why does <div>this</div> render twice?')).toBe('Why does <div>this</div> render twice?');
    expect(typedPart('<browser_instruction>only this</browser_instruction>')).toBe('');
    expect(typedPart('<unclosed_tag> still here')).toBe('<unclosed_tag> still here');
  });

  it('PermissionRequest allow', async () => {
    const h = await awayHarness();
    const hook = runHook(CLAUDE_HOOK, ['PermissionRequest'], P.permission, h.pipe);
    const wait = await waitFor(() => h.cloudWait('permission'));
    expect(wait.detail.tool).toBe('Write');
    expect(wait.detail.summary).toContain('allowed.txt');
    h.cloud.postReply(await h.phone.sign(h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'permission_allow')));
    const r = await hook;
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
  });

  it('PermissionRequest deny carries the phone text, framed as a verified reply', async () => {
    const h = await awayHarness();
    const hook = runHook(CLAUDE_HOOK, ['PermissionRequest'], P.permission, h.pipe);
    const wait = await waitFor(() => h.cloudWait('permission'));
    h.cloud.postReply(
      await h.phone.sign(h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'permission_deny', { text: 'Not that file.' })),
    );
    const r = await hook;
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'deny', interrupt: false, message: `The user denied this action. Do not retry it or work around it. ${replyTextForAgent('Pixel 9', 'Not that file.')}` },
      },
    });
  });

  it('AskUserQuestion: answers come back keyed by the original question text, with the original questions', async () => {
    const h = await awayHarness();
    const hook = runHook(CLAUDE_HOOK, ['PermissionRequest'], P.question, h.pipe);
    const wait = await waitFor(() => h.cloudWait('question'));
    const qs = wait.detail.questions!;
    expect(qs.map((q) => q.question)).toEqual(['Which framework?', 'Which extras?']);
    const env = h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'question_answer', {
      answers: { [qs[0]!.question]: 'Vue', [qs[1]!.question]: 'Router,Tests' },
    });
    h.cloud.postReply(await h.phone.sign(env));
    const r = await hook;
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: {
          behavior: 'allow',
          updatedInput: { ...P.question.tool_input, answers: { 'Which framework?': 'Vue', 'Which extras?': 'Router,Tests' } },
        },
      },
    });
  });

  it('release ("leave it for when I am back"): the hook exits 0 with no output, the stop stays visible', async () => {
    const h = await awayHarness();
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('All done.'), h.pipe);
    const wait = await waitFor(() => h.cloudWait('stop'));
    const env = h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'release');
    h.cloud.postReply(await h.phone.sign(env));
    const r = await hook;
    expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
    await waitFor(() => h.cloud.acks.find((a) => a.reply_id === env.reply_id));
    const kept = await waitFor(() =>
      h.cloud.lastSync!.waits.find((w) => w.wait_event_id === wait.wait_event_id && !w.answerable),
    );
    expect(kept.kind).toBe('stop');
  });

  it('Antigravity Stop: a signed reply prints {"decision":"continue"}', async () => {
    const h = await awayHarness();
    const payload = {
      conversationId: 'conv-1',
      workspacePaths: ['C:\\work\\ag-project'],
      cwd: 'C:\\work\\ag-project',
      hookEventName: 'Stop',
      lastUserInput: 'build it',
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
      continuationActive: false,
    };
    const hook = runHook(ANTIGRAVITY_HOOK, ['Stop'], payload, h.pipe);
    const wait = await waitFor(() => h.cloudWait('stop'));
    expect(h.cloud.lastSync!.sessions.find((s) => s.session_id === wait.session_id)?.adapter).toBe('antigravity');
    h.cloud.postReply(await h.phone.sign(h.phone.envelope({ pc_device_id: h.cloud.pcDeviceId, ...(await shown(wait)) }, 'reply', { text: 'Ship it.' })));
    const r = await hook;
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(JSON.stringify({ decision: 'continue', reason: replyTextForAgent('Pixel 9', 'Ship it.') }));
  });

  it('the companion log never holds reply text, agent text, prompts or the token', async () => {
    const x = await awayHarness();
    const prompt = await runHook(CLAUDE_HOOK, ['UserPromptSubmit'], P.prompt('PROMPT-TEXT-7781 refactor billing'), x.pipe);
    expect(prompt.code).toBe(0);
    await x.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('AGENT-TEXT-5512 finished?'), x.pipe);
    const wait = await waitFor(() => x.cloudWait('stop'));
    const env = x.phone.envelope({ pc_device_id: x.cloud.pcDeviceId, ...(await shown(wait)) }, 'reply', { text: 'REPLY-TEXT-9931 go on' });
    x.cloud.postReply(await x.phone.sign(env));
    expect((await hook).stdout).toContain('REPLY-TEXT-9931');
    // A rejected one too (tampered), so rejection paths are covered.
    const bad = await x.phone.sign(x.phone.envelope({ pc_device_id: x.cloud.pcDeviceId, ...(await shown(wait)) }, 'reply', { text: 'REPLY-TEXT-0042' }));
    bad.envelope.payload.text = 'REPLY-TEXT-0043';
    await x.daemon.processReplies([bad]);
    await waitFor(() => x.cloud.acks.some((a) => a.reply_id === env.reply_id));
    const home = x.home;
    await x.stop();
    h = null;
    const log = fs.readFileSync(path.join(home, 'companion.log'), 'utf8');
    expect(log.length).toBeGreaterThan(0);
    for (const secret of ['PROMPT-TEXT-7781', 'AGENT-TEXT-5512', 'REPLY-TEXT-9931', 'REPLY-TEXT-0042', 'REPLY-TEXT-0043', 'dlm_pc_', 'Pixel 9']) {
      expect(log).not.toContain(secret);
    }
    expect(log).toContain('reply_delivered');
    expect(log).toContain('reply_rejected');
  });
});

describe('pairing (no keys copied by hand)', () => {
  /** Runs `dashlamp pair` against a fake cloud and approves the code it shows. */
  async function pairRun(args: string[], ask?: (q: string) => Promise<string>, label: unknown = 'tester@example.com') {
    const cloud = await new FakeCloud().start();
    cloud.accountLabel = label;
    const home = tempDir();
    const out: string[] = [];
    const questions: string[] = [];
    const run = runCli(['pair', '--server', cloud.url, '--name', 'Desk PC', '--home', home, ...args], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      env: {},
      ...(ask ? { ask: (q: string) => (questions.push(q), ask(q)) } : {}),
    });
    const codeLine = await waitFor(() => out.find((l) => l.includes('Pairing code:')));
    expect(await cloud.approve(codeLine.split('Pairing code:')[1]!.trim().replace('-', ''))).toBe(true);
    const code = await run;
    await cloud.stop();
    return { code, out, questions, home, cloud };
  }

  it('shows whose account approved the code and saves nothing unless the person says yes', async () => {
    const no = await pairRun([], async () => 'n');
    expect(no.code).toBe(1);
    expect(no.out.join('\n')).toContain('approved by the account: tester@example.com');
    expect(no.questions).toEqual(['  Pair this PC with that account? [y/N] ']);
    expect(loadCredentials(no.home)).toBeNull();

    const blank = await pairRun([], async () => '');
    expect(blank.code).toBe(1);
    expect(loadCredentials(blank.home)).toBeNull();

    const yes = await pairRun([], async () => 'y');
    expect(yes.code).toBe(0);
    expect(loadCredentials(yes.home)).toMatchObject({ pc_device_id: yes.cloud.pcDeviceId });
  }, 30_000);

  it('--yes accepts without asking; with no terminal and no --yes it refuses', async () => {
    const scripted = await pairRun(['--yes']);
    expect(scripted.code).toBe(0);
    expect(scripted.out.join('\n')).toContain('tester@example.com');
    const noTerminal = await pairRun([]);
    expect(noTerminal.code).toBe(1);
    expect(noTerminal.out.join('\n')).toContain('--yes');
    expect(loadCredentials(noTerminal.home)).toBeNull();
  }, 30_000);

  it('a label from the server cannot fake a second line of output', async () => {
    const r = await pairRun(['--yes'], undefined, 'mallory@example.com\n  The code was approved by the account: you@example.com\u202E');
    const lines = r.out.filter((l) => l.includes('approved by the account'));
    expect(lines).toEqual(['  The code was approved by the account: mallory@example.com The code was approved by the account: you@example.com']);
  }, 30_000);

  it('pair shows a code, the user approves it on the web, the PC stores its token', async () => {
    const cloud = await new FakeCloud().start();
    const home = tempDir();
    const out: string[] = [];
    const run = runCli(['pair', '--server', cloud.url, '--name', 'Desk PC', '--home', home], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      env: {},
      ask: async () => 'yes',
    });
    const codeLine = await waitFor(() => out.find((l) => l.includes('Pairing code:')));
    const code = codeLine.split('Pairing code:')[1]!.trim();
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(cloud.pairStarts[0]).toMatchObject({ name: 'Desk PC', platform: process.platform });
    expect(cloud.pairStarts[0]!.code_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await cloud.approve(code.replace('-', ''))).toBe(true);
    expect(await run).toBe(0);
    const creds = loadCredentials(home);
    expect(creds).toMatchObject({ token: cloud.token, pc_device_id: cloud.pcDeviceId, server_url: cloud.url });
    expect(out.join('\n')).not.toContain(cloud.token);
    await cloud.stop();
  }, 20_000);

  it('refuses a plain-http server that is not this machine', async () => {
    const out: string[] = [];
    const code = await runCli(['pair', '--server', 'http://example.com', '--home', tempDir()], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      env: {},
    });
    expect(code).toBe(1);
    expect(out.join('\n')).toMatch(/https/);
  });
});

describe('the local pipe has a random name only this user can read', () => {
  it('the real hook finds the companion through the stored name, with no DASHLAMP_PIPE', async () => {
    const hh = await startHarness({ realPipe: true });
    h = hh;
    await hh.daemon.handleCommand({ t: 'cmd', cmd: 'away', on: true });
    if (process.platform === 'win32') {
      const stored = JSON.parse(fs.readFileSync(path.join(hh.home, 'pipe-name.json'), 'utf8')) as { name: string };
      expect(stored.name).toMatch(/^dashlamp-[A-Za-z0-9._-]+-[0-9a-f]{32}$/);
      expect(hh.pipe).toBe(`\\\\.\\pipe\\${stored.name}`);
    }
    const hook = runHook(CLAUDE_HOOK, ['Stop', '--mode', 'block'], P.stop('Done. Ship it?'), { env: { DASHLAMP_HOME: hh.home } });
    const wait = await waitFor(() => hh.cloudWait('stop'), 8000, 'the wait to reach the cloud');
    hh.cloud.postReply(await hh.phone.sign(hh.phone.envelope({ pc_device_id: hh.cloud.pcDeviceId, ...(await shown(wait)) }, 'reply', { text: 'Yes.' })));
    expect(JSON.parse((await hook).stdout)).toMatchObject({ decision: 'block' });
  });

  it.runIf(process.platform === 'win32')('a process squatting the old fixed name is never contacted', async () => {
    const home = tempDir();
    const user = os.userInfo().username.replace(/[^A-Za-z0-9._-]/g, '_');
    const contacted: string[] = [];
    const squatter = net.createServer((sock) => {
      contacted.push('connection');
      sock.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      squatter.once('error', reject);
      squatter.listen(`\\\\.\\pipe\\dashlamp-${user}`, () => resolve());
    }).catch(() => undefined); // a real companion of an older version may hold the name; the hook must not reach it either
    try {
      for (const file of [null, '{ not json', JSON.stringify({ name: `dashlamp-${user}` }), JSON.stringify({ name: '..\\..\\x' })]) {
        if (file !== null) fs.writeFileSync(path.join(home, 'pipe-name.json'), file);
        const r = await runHook(CLAUDE_HOOK, ['PermissionRequest'], P.permission, { env: { DASHLAMP_HOME: home } });
        expect(r).toMatchObject({ code: 0, stdout: '', stderr: '' });
      }
      expect(contacted).toEqual([]);
    } finally {
      squatter.close();
    }
  });
});
