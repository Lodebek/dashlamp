import { describe, expect, it } from 'vitest';
import { isSameMessage, type MergedTurn } from '../src/lib/conversation-merge';
import type { MadeFile } from '../src/lib/core';
import { fileNamedBy, openableByName, splitBarePaths } from '../src/lib/file-links';
import { sentTurn } from '../src/lib/sent-turn';

describe('the agent\u2019s last message is shown once', () => {
  it('matches the waiting question, whose home folder is written ~, with the conversation, which has it in full', () => {
    const inFull = [
      'Done. The PDF is at `C:\\Users\\Some One\\Documents\\try\\cat_and_dog.pdf`.',
      'Done. The PDF is at C:/Users/sam/Documents/try/cat_and_dog.pdf',
      'Done. Saved under /c/Users/sam/x.pdf and /home/sam/y.pdf',
      'Your home folder is C:\\Users\\sam.',
    ];
    const short = [
      'Done. The PDF is at `~\\Documents\\try\\cat_and_dog.pdf`.',
      'Done. The PDF is at ~/Documents/try/cat_and_dog.pdf',
      'Done. Saved under ~/x.pdf and ~/y.pdf',
      'Your home folder is ~.',
    ];
    inFull.forEach((full, i) => expect(isSameMessage(full, short[i]!), full).toBe(true));
  });
  it('matches a long message that was cut with an ellipsis', () => {
    expect(isSameMessage('one two three four five', 'one two thr\u2026')).toBe(true);
    expect(isSameMessage('one two three', 'something else\u2026')).toBe(false);
  });
});

const file = (name: string, type: MadeFile['type'] = 'pdf', at = 1): MadeFile => ({ id: `${name}-${at}`, name, size: 10, type, at });

describe('paths that name a made file', () => {
  const byName = openableByName([file('cat_and_dog.pdf'), file('chart.png', 'png'), file('slides.pptx', null)]);
  it('a code span that is the file, or a path ending in it', () => {
    for (const span of ['cat_and_dog.pdf', '~/Documents/a/cat_and_dog.pdf', 'C:\\Users\\Some One\\a b\\cat_and_dog.pdf', 'out/CAT_AND_DOG.PDF']) {
      expect(fileNamedBy(span, byName)?.name, span).toBe('cat_and_dog.pdf');
    }
  });
  it('leaves every other span alone', () => {
    for (const span of ['node make.mjs out/cat_and_dog.pdf', '~/Documents/other.pdf', 'my_cat_and_dog.pdf', 'slides.pptx', 'cat_and_dog.pdf.bak', '~/cat_and_dog.pdf/x']) {
      expect(fileNamedBy(span, byName), span).toBeUndefined();
    }
  });
  it('a bare path in prose, and only the path', () => {
    const found = (t: string) => splitBarePaths(t, byName).filter((p) => p.file).map((p) => p.text);
    expect(found('Saved to ~/Documents/x/cat_and_dog.pdf.')).toEqual(['~/Documents/x/cat_and_dog.pdf']);
    expect(found('See C:\\Users\\Some One\\out\\chart.png and build/chart.png now')).toEqual(['C:\\Users\\Some One\\out\\chart.png', 'build/chart.png']);
    expect(found('The file cat_and_dog.pdf is ready')).toEqual([]);
    expect(found('Not ~/a/other.pdf but out/chart.png')).toEqual(['out/chart.png']);
    expect(found('at https://example.com/cat_and_dog.pdf or ~/a/other.pdf or ~/a/cat_and_dog.pdfx')).toEqual([]);
    expect(splitBarePaths('a ~/b/chart.png c', byName).map((p) => p.text).join('')).toBe('a ~/b/chart.png c');
  });
});

describe('which turn is the message just sent', () => {
  const turn = (index: number, who: 'you' | 'agent', text: string, extra: { via?: string; at?: number } = {}): MergedTurn => ({
    index,
    turn: { who, text, at: extra.at ?? 1000 + index, ...(extra.via ? { via: extra.via } : {}) },
  });
  const turns = [turn(0, 'you', 'Continue', { via: 'Phone' }), turn(1, 'agent', 'ok'), turn(2, 'you', 'Continue', { via: 'Phone' }), turn(3, 'agent', 'ok')];

  it('the first matching turn after the one the conversation ended on', () => {
    expect(sentTurn(turns, { action: 'reply', text: 'Continue', after: 1, sentAt: null })).toBe(2);
    expect(sentTurn(turns, { action: 'reply', text: 'Continue', after: 3, sentAt: 5000 })).toBeNull();
  });
  it('on a later visit, by the time it was sent', () => {
    expect(sentTurn(turns, { action: 'reply', after: null, sentAt: 1062 })).toBe(2);
    expect(sentTurn(turns, { action: 'reply', after: null, sentAt: null })).toBeNull();
  });
  it('a picked answer is found though it is not written as a reply', () => {
    expect(sentTurn([turn(4, 'you', 'Colour: Blue')], { action: 'question_answer', text: 'Blue', after: 3, sentAt: null })).toBe(4);
  });
  it('allow and deny have no turn of yours', () => {
    expect(sentTurn(turns, { action: 'permission_allow', after: 1, sentAt: null })).toBeNull();
  });
});
