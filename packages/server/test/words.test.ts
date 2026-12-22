import { describe, expect, it } from 'vitest';
import { durationWords, failedWords, finishedWords, needsWords, plainExcerpt, shortTitle, TEST_BODY, TEST_TITLE } from '../src/push/words.js';
import { resultPayload, testPayload, waitPayload } from '../src/push/notify.js';

describe('notification words', () => {
  it('shortens a long project name at a word boundary before the verb is added, so the verb is never cut and the title stays within 30', () => {
    const t = shortTitle('Refactor the whole billing pipeline and its tests');
    expect(t.length).toBeLessThanOrEqual(20);
    expect(t).toBe('Refactor the whole…');
    expect(shortTitle('x'.repeat(80))).toBe(`${'x'.repeat(19)}…`);
    expect(shortTitle('Short one')).toBe('Short one');
    expect(shortTitle('   ')).toBe('A session');
    const w = needsWords({ title: 'Refactor the whole billing pipeline and its tests', kind: 'question', excerpt: 'Which?', showQuestion: true });
    expect(w.title.endsWith(' needs you')).toBe(true);
    expect(w.title.length).toBeLessThanOrEqual(30);
    expect(failedWords({ title: 'y'.repeat(60), ranSeconds: 1, showQuestion: true }).title.length).toBeLessThanOrEqual(30);
    expect(finishedWords({ title: 'y'.repeat(60), ranSeconds: 1, showQuestion: true }).title.length).toBeLessThanOrEqual(30);
  });

  it('Needs you: the question, in plain words, first 140 characters', () => {
    const w = needsWords({ title: 'Fix login', kind: 'question', excerpt: '## Heading\n\nShould I use **bold**   and `code` here?\n- or [a link](http://x.test)', showQuestion: true });
    expect(w).toEqual({ title: 'Fix login needs you', body: 'Heading Should I use bold and code here? or a link' });
    // Filler openers go, however many.
    expect(needsWords({ title: 'T', kind: 'question', excerpt: 'Sure! Okay, which database should I use?', showQuestion: true }).body).toBe('which database should I use?');
    expect(needsWords({ title: 'T', kind: 'question', excerpt: 'Hi there. Great, should I delete the old files?', showQuestion: true }).body).toBe('should I delete the old files?');
    const long = needsWords({ title: 'T', kind: 'question', excerpt: 'word '.repeat(60), showQuestion: true });
    expect(long.body.length).toBe(140);
    expect(long.body.endsWith('…')).toBe(true);
  });

  it('Needs you without an excerpt says what kind of wait it is', () => {
    expect(needsWords({ title: 'T', kind: 'permission', excerpt: '', showQuestion: true }).body).toBe('It wants your approval to go on.');
    expect(needsWords({ title: 'T', kind: 'stop', excerpt: null, showQuestion: true }).body).toBe('It is waiting for your next instruction.');
    expect(needsWords({ title: 'T', kind: 'question', excerpt: '```code only```', showQuestion: true }).body).toBe('It has a question for you.');
  });

  it('Failed and finished', () => {
    expect(failedWords({ title: 'Build', ranSeconds: 410, showQuestion: true })).toEqual({ title: 'Build failed', body: 'Stopped on an error after 7 min.' });
    expect(failedWords({ title: 'Build', ranSeconds: null, showQuestion: true }).body).toBe('Stopped on an error.');
    expect(finishedWords({ title: 'Build', ranSeconds: 3900, showQuestion: true })).toEqual({ title: 'Build finished', body: 'Ran 1 h 5 min. Tap to read the results.' });
    expect(finishedWords({ title: 'Build', ranSeconds: null, showQuestion: true }).body).toBe('Tap to read the results.');
    expect(durationWords(45)).toBe('45 s');
    expect(durationWords(7200)).toBe('2 h');
  });

  it('with the setting off every body is the same short line and the titles keep the verb', () => {
    const q = needsWords({ title: 'Fix login', kind: 'question', excerpt: 'SECRET?', showQuestion: false });
    expect(q).toEqual({ title: 'Fix login needs you', body: 'Open DashLamp to read it.' });
    expect(failedWords({ title: 'B', ranSeconds: 5, showQuestion: false })).toEqual({ title: 'B failed', body: 'Open DashLamp to read it.' });
    expect(finishedWords({ title: 'B', ranSeconds: 5, showQuestion: false })).toEqual({ title: 'B finished', body: 'Open DashLamp to read it.' });
  });

  it('the test notification, and no payload carries a large image', () => {
    const t = testPayload();
    expect(t).toMatchObject({ title: TEST_TITLE, body: TEST_BODY, level: 1, url: '/app' });
    expect(TEST_TITLE).toBe('Test: a session needs you');
    expect(TEST_BODY).toBe('This is what you will see. Tap to open DashLamp.');
    const sid = '11111111-1111-4111-8111-111111111111';
    for (const p of [t, waitPayload({ session_id: sid, kind: 'question', title: 'T', excerpt: 'Q?', showQuestion: true }), resultPayload({ session_id: sid, title: 'T', failed: false, level: 2, ranSeconds: 700, showQuestion: true, finishedAt: 1_800_000_000 })]) {
      expect(p).not.toHaveProperty('icon');
      expect(p).not.toHaveProperty('image');
      expect(p.title).not.toBe('DashLamp');
    }
  });
});
