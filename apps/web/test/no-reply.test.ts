import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NO_REPLY_REASONS } from '../src/lib/core';
import { noReplyWords } from '../src/lib/no-reply';

describe('why a session cannot be answered from here', () => {
  it('says the exact words for each case', () => {
    const say = (r: Parameters<typeof noReplyWords>[0]) => noReplyWords(r, 'Desk PC', 'IDLE').text;
    expect(noReplyWords('not_connected', 'Desk PC', 'IDLE').heading).toBe('Not connected yet');
    expect(say('not_connected')).toBe(
      "This session is listed because Amberlight on Desk PC can see it, but DashLamp is not connected to it, so it can only be answered at Desk PC. To connect your sessions, run `dashlamp setup` on Desk PC, then reload this session's window.",
    );
    expect(say('ended')).toBe('This session has ended on Desk PC.');
    expect(say('idle')).toBe('This session has been idle for more than 7 days, so Desk PC stopped listening for it. Send it a message at Desk PC to wake it.');
    expect(say('working')).toBe('It is working. You can answer when it stops.');
    expect(say('needs_update')).toBe("DashLamp on Desk PC needs updating for this session. Run `dashlamp setup` on Desk PC, then reload this session's window.");
  });
  it('has its own words for every case the computer can send', () => {
    const texts = NO_REPLY_REASONS.map((r) => noReplyWords(r, 'Desk PC', 'IDLE').text);
    expect(new Set(texts).size).toBe(NO_REPLY_REASONS.length);
    expect(texts).not.toContain(noReplyWords(undefined, 'Desk PC', 'IDLE').text);
  });
  it('the old list of guesses is nowhere in the app', () => {
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(tsx?|jsx?)$/.test(f));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => readFileSync(join(src, f), 'utf8').includes('That happens when'))).toEqual([]);
  });
});
