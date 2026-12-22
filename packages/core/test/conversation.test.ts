import { describe, expect, it } from 'vitest';
import { CONVERSATION_PAGE_CHARS, conversationContext, conversationPage, ConversationReader, isConversationPage, type ConversationTurn } from '../src/index.js';

const line = (o: unknown) => JSON.stringify(o);
const user = (content: unknown, extra: object = {}) => line({ type: 'user', timestamp: '2026-12-20T10:00:00Z', message: { role: 'user', content }, ...extra });
const agent = (content: unknown, extra: object = {}) => line({ type: 'assistant', timestamp: '2026-12-20T10:00:05Z', message: { role: 'assistant', content }, ...extra });
const read = (lines: string[]): ConversationTurn[] => {
  const r = new ConversationReader();
  for (const l of lines) r.push(l);
  return r.turns();
};

describe('reading a Claude Code transcript as a conversation', () => {
  it('keeps what the person typed and drops what was wrapped around it', () => {
    const turns = read([
      user([
        { type: 'text', text: '<browser_instruction># Claude in Chrome\nlots of text</browser_instruction>' },
        { type: 'text', text: '<ide_opened_file>The user opened foo.ts</ide_opened_file>\nAsk me which colour I prefer.' },
      ]),
    ]);
    expect(turns).toEqual([{ who: 'you', text: 'Ask me which colour I prefer.', at: 1797760800 }]);
  });

  it('joins the pieces of one agent turn, and lists what it did without the contents', () => {
    const turns = read([
      user('Fix the build'),
      agent([{ type: 'thinking', thinking: 'private reasoning' }]),
      agent([{ type: 'text', text: 'Looking at it.' }]),
      agent([{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cat .env && npm run build', description: 'Build the app' } }]),
      user([{ type: 'tool_result', tool_use_id: 't1', content: 'SECRET=abc123 build ok' }]),
      agent([{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: 'C:\\repo\\src\\app.ts', old_string: 'a', new_string: 'b' } }]),
      user([{ type: 'tool_result', tool_use_id: 't2', content: 'edited' }]),
      agent([{ type: 'text', text: 'Fixed.' }]),
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toEqual({ who: 'agent', text: 'Looking at it.\n\nFixed.', at: 1797760805, did: ['Ran a command: Build the app', 'Edited app.ts'] });
    const all = JSON.stringify(turns);
    expect(all).not.toContain('SECRET');
    expect(all).not.toContain('cat .env');
    expect(all).not.toContain('private reasoning');
  });

  it('shows a question the agent asked and the answer the person picked', () => {
    const turns = read([
      agent([{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Red or blue?', options: [{ label: 'Red' }, { label: 'Blue' }] }] } }]),
      user([{ type: 'tool_result', tool_use_id: 'q1', content: 'Your questions have been answered: "Red or blue?"="Blue". You can now continue with the user\'s answers in mind.' }]),
      agent([{ type: 'text', text: 'Blue it is.' }]),
    ]);
    expect(turns.map((t) => [t.who, t.text])).toEqual([
      ['agent', 'Red or blue?\n- Red\n- Blue'],
      ['you', 'Blue'],
      ['agent', 'Blue it is.'],
    ]);
  });

  it('shows a reply that came through DashLamp as the person\'s, naming the device', () => {
    const turns = read([
      user(
        '<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "Stop": Reply from Pixel phone (signed on the user\'s paired device and verified on this computer):\nBlack, and make it matte\n</system-reminder>',
      ),
    ]);
    expect(turns).toEqual([{ who: 'you', text: 'Black, and make it matte', at: 1797760800, via: 'Pixel phone' }]);
  });

  it('skips helper-agent lines, internal records, hidden lines and broken lines', () => {
    const turns = read([
      line({ type: 'api-request-blob', message: { role: 'user', content: [{ type: 'text', text: 'internal copy' }] } }),
      line({ type: 'attachment', attachment: { type: 'instructions' } }),
      user('from a helper', { isSidechain: true }),
      user('hidden', { isMeta: true }),
      user('a summary of earlier work', { isCompactSummary: true }),
      user('another agent said this', { turnOrigin: 'peer' }),
      user('typed by the person', { turnOrigin: 'human' }),
      user('a task notice', { turnOrigin: 'task_notification' }),
      user('sent through the command line', { turnOrigin: 'sdk' }),
      user('<system-reminder>only a reminder</system-reminder>'),
      '{"type":"user","message":{"role":"user","content":"cut off mid-wri',
      '',
      user('Real one'),
    ]);
    expect(turns.map((t) => t.text)).toEqual(['typed by the person', 'sent through the command line', 'Real one']);
  });

  it('pages from the end, never splitting a turn, and can page back', () => {
    const turns: ConversationTurn[] = Array.from({ length: 10 }, (_, i) => ({ who: i % 2 ? 'agent' : 'you', text: 'x'.repeat(20_000), at: i }));
    const last = conversationPage(turns);
    expect(last.total).toBe(10);
    expect(last.turns.length).toBe(2);
    expect(last.first).toBe(8);
    expect(last.turns.reduce((n, t) => n + t.text.length, 0)).toBeLessThanOrEqual(CONVERSATION_PAGE_CHARS);
    const earlier = conversationPage(turns, last.first);
    expect([earlier.first, earlier.turns.length]).toEqual([6, 2]);
    expect(conversationPage(turns, 0).turns).toEqual([]);
    // Sized in bytes: text in a script that takes three bytes a character fills a page three times as fast.
    const wide: ConversationTurn[] = Array.from({ length: 6 }, (_, i) => ({ who: 'you', text: '\u6f22'.repeat(10_000), at: i }));
    expect(conversationPage(wide).turns.length).toBe(1);
    const huge = conversationPage([{ who: 'agent', text: 'y'.repeat(CONVERSATION_PAGE_CHARS * 2), at: null }]);
    expect(huge.turns.length).toBe(1);
    expect(isConversationPage(JSON.parse(JSON.stringify(last)))).toBe(true);
    expect(isConversationPage({ v: 1, first: 0, total: 1, turns: [{ who: 'server', text: 'x', at: null }] })).toBe(false);
  });

  it('cuts one enormous message and says so', () => {
    const turns = read([agent([{ type: 'text', text: 'z'.repeat(60_000) }])]);
    expect(turns[0]!.text.length).toBeLessThan(25_000);
    expect(turns[0]!.text).toMatch(/not shown here/);
  });

  it('the context string names the session, the PC and the position', () => {
    const a = conversationContext({ session_id: 's1', pc_device_id: 'pc1', first: 0, total: 4 });
    expect(a).toBe(conversationContext({ pc_device_id: 'pc1', total: 4, first: 0, session_id: 's1' }));
    expect(a).not.toBe(conversationContext({ session_id: 's2', pc_device_id: 'pc1', first: 0, total: 4 }));
    expect(a).toContain('dashlamp-conversation-v1');
  });
});
