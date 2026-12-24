import { describe, expect, it } from 'vitest';
import { answersAsk, mergePages, type OpenedPage } from '../src/lib/conversation-merge';
import type { ConversationTurn } from '../src/lib/core';

const t = (text: string, who: 'you' | 'agent' = 'agent'): ConversationTurn => ({ who, text, at: null });
const page = (first: number, total: number, texts: string[], uploaded_at: number): OpenedPage => ({
  page: { v: 1, first, total, turns: texts.map((x) => t(x)) },
  uploaded_at,
});

describe('mergePages', () => {
  it('says nothing is loaded for no pages', () => {
    expect(mergePages([])).toEqual({ turns: [], lowest: null, total: null, hasEarlier: false });
  });

  it('orders turns by index whatever order the pages arrive in', () => {
    const m = mergePages([page(3, 5, ['d', 'e'], 20), page(0, 5, ['a', 'b', 'c'], 10)]);
    expect(m.turns.map((x) => x.turn.text)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(m.turns.map((x) => x.index)).toEqual([0, 1, 2, 3, 4]);
    expect(m.lowest).toBe(0);
    expect(m.hasEarlier).toBe(false);
  });

  it('lets the page uploaded later win where pages overlap', () => {
    const m = mergePages([page(2, 4, ['new2', 'new3'], 50), page(1, 3, ['old1', 'old2'], 10)]);
    expect(m.turns.map((x) => x.turn.text)).toEqual(['old1', 'new2', 'new3']);
    expect(m.total).toBe(4);
  });

  it('reports the lowest index and whether earlier turns exist', () => {
    const m = mergePages([page(7, 9, ['x', 'y'], 5)]);
    expect(m.lowest).toBe(7);
    expect(m.hasEarlier).toBe(true);
    expect(m.total).toBe(9);
  });

  it('takes the total from the latest upload and drops turns beyond it', () => {
    const m = mergePages([page(0, 4, ['a', 'b', 'c', 'd'], 10), page(0, 2, ['a', 'b'], 20)]);
    expect(m.total).toBe(2);
    expect(m.turns).toHaveLength(2);
  });

  it('handles a page with no turns', () => {
    const m = mergePages([page(0, 0, [], 1)]);
    expect(m).toEqual({ turns: [], lowest: null, total: 0, hasEarlier: false });
  });
});

import { isSameMessage } from '../src/lib/conversation-merge';

describe('isSameMessage', () => {
  it('matches the same words whatever the spacing', () => {
    expect(isSameMessage('Done.\n\nWhat next?', 'Done. What  next?')).toBe(true);
  });
  it('matches a last message that is the end of a longer turn', () => {
    expect(isSameMessage('First I looked.\n\nAll done. Want more?', 'All done. Want more?')).toBe(true);
  });
  it('matches a message the PC shortened', () => {
    expect(isSameMessage('Short', 'Short and then some more words')).toBe(true);
  });
  it('does not match different text or empty text', () => {
    expect(isSameMessage('One thing', 'Another thing')).toBe(false);
    expect(isSameMessage('', 'x')).toBe(false);
    expect(isSameMessage('x', '  ')).toBe(false);
  });
});

describe('whether a stored page answers a request', () => {
  const ask = { requested_at: 1000, request: 7 };
  it('goes by the request number when the PC says which it answered', () => {
    expect(answersAsk({ uploaded_at: 1005, answers: 6 }, ask)).toBe(false);
    expect(answersAsk({ uploaded_at: 1000, answers: 7 }, ask)).toBe(true);
    expect(answersAsk({ uploaded_at: 1001, answers: 8 }, ask)).toBe(true);
  });
  it('goes by the server clock for a PC program that does not say', () => {
    expect(answersAsk({ uploaded_at: 999 }, ask)).toBe(false);
    expect(answersAsk({ uploaded_at: 1000 }, ask)).toBe(true);
  });
});
