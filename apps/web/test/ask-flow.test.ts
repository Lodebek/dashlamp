import { describe, expect, it } from 'vitest';
import { endFailureText, followAsk } from '../src/lib/ask-flow';
import type { AskResponse } from '../src/data/wire';

const row = (status: AskResponse['status'], reason: string | null = null): AskResponse => ({ request_id: 'r', pc_device_id: 'p', kind: 'end', status, reason });

function run(answers: AskResponse[]) {
  let t = 0;
  let i = 0;
  return followAsk('r', { get: async () => answers[Math.min(i++, answers.length - 1)]!, sleep: async (ms) => void (t += ms), now: () => t });
}

describe('following a request to a computer', () => {
  it('ends with what the computer said', async () => {
    expect(await run([row('queued'), row('taken'), row('done')])).toEqual({ kind: 'done' });
    expect(await run([row('refused', 'not_ours')])).toEqual({ kind: 'refused', reason: 'not_ours' });
  });

  it('says the computer is not reachable when it never takes it', async () => {
    expect(await run([row('queued')])).toEqual({ kind: 'unreachable' });
  });

  it('gives the refusal in plain words', () => {
    expect(endFailureText({ kind: 'refused', reason: 'not_ours' }, 'Desk')).toBe('This session was not started from a device, or its window is already closed.');
  });
});
