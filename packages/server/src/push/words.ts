/**
 * What a notification says. The title carries the news (a phone already shows which app it is
 * from) in one line of at most 30 characters: the PROJECT's name (the short label, trimmed to 20) and
 * the verb. The body leads with the substance, because a collapsed banner shows only its first
 * 40 characters or so; the rest is for the expanded view. Pure: no I/O.
 *
 *   Needs you   title "<project> needs you"   body: the question, filler stripped, up to 140 characters
 *   Failed      title "<project> failed"      body: "Stopped on an error after <ran>."
 *   New result  title "<project> finished"    body: "Ran <ran>. Tap to read the results."
 *   Test        title "Test: a session needs you"
 *
 * With "Show the question in notifications" off, every body reads "Open DashLamp to read it." and the
 * title keeps only the session's name and the verb.
 */
import { PRODUCT, type WaitKind } from '@dashlamp/core';

export const TITLE_PROJECT_MAX = 20;
export const BODY_MAX = 140;
export const HIDDEN_BODY = `Open ${PRODUCT.name} to read it.`;
export const TEST_TITLE = 'Test: a session needs you';
export const TEST_BODY = `This is what you will see. Tap to open ${PRODUCT.name}.`;

/** The project's name, cut at a word boundary to 20 characters, with an ellipsis. */
export function shortTitle(title: string, max = TITLE_PROJECT_MAX): string {
  const t = title.replace(/\s+/g, ' ').trim() || 'A session';
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  const base = space >= Math.floor(max / 2) ? cut.slice(0, space) : cut;
  return `${base.replace(/[\s.,;:!?-]+$/, '')}…`;
}

/** Openers that say nothing: "Sure!", "Okay,", "Hi there.", "Of course,". Stripped from the front, repeatedly. */
const FILLER = /^(?:sure|okay|ok|alright|all right|great|perfect|got it|of course|certainly|absolutely|hello|hi|hey|thanks|thank you|good (?:morning|afternoon|evening))(?:\s+there)?\s*[!.,:;-]+\s*/i;

/** Plain words from an excerpt: no markdown marks, no filler opener, single spaces, at most `max` characters. */
export function plainExcerpt(text: string, max = BODY_MAX): string {
  let t = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[`*_~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 4; i++) {
    const next = t.replace(FILLER, '');
    if (next === t) break;
    t = next.trim();
  }
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

/** "45 s", "12 min", "2 h", "1 h 5 min". */
export function durationWords(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}

export interface Words {
  title: string;
  body: string;
}

const NO_EXCERPT: Record<WaitKind, string> = {
  question: 'It has a question for you.',
  permission: 'It wants your approval to go on.',
  stop: 'It is waiting for your next instruction.',
};

export function needsWords(n: { title: string; kind: WaitKind; excerpt: string | null; showQuestion: boolean }): Words {
  const title = `${shortTitle(n.title)} needs you`;
  if (!n.showQuestion) return { title, body: HIDDEN_BODY };
  const q = plainExcerpt(n.excerpt ?? '');
  return { title, body: q === '' ? NO_EXCERPT[n.kind] : q };
}

export function failedWords(n: { title: string; ranSeconds: number | null; showQuestion: boolean }): Words {
  const title = `${shortTitle(n.title)} failed`;
  if (!n.showQuestion) return { title, body: HIDDEN_BODY };
  return { title, body: n.ranSeconds === null ? 'Stopped on an error.' : `Stopped on an error after ${durationWords(n.ranSeconds)}.` };
}

export function finishedWords(n: { title: string; ranSeconds: number | null; showQuestion: boolean }): Words {
  const title = `${shortTitle(n.title)} finished`;
  if (!n.showQuestion) return { title, body: HIDDEN_BODY };
  return { title, body: n.ranSeconds === null ? 'Tap to read the results.' : `Ran ${durationWords(n.ranSeconds)}. Tap to read the results.` };
}
