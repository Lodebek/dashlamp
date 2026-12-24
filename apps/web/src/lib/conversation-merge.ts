/**
 * Putting opened conversation pages together. The cloud keeps a few sealed pages per session, and
 * pages can overlap (the newest page is uploaded again when the conversation grows). Turns are
 * keyed by their index in the conversation; where two pages cover the same index, the page
 * uploaded later wins. Pure: no storage, no network.
 */
import type { ConversationPage, ConversationTurn } from './core';

export interface OpenedPage {
  page: ConversationPage;
  /** Unix seconds the cloud received this page. */
  uploaded_at: number;
  /** The number of the request the PC made this page for; absent from an older PC program. */
  answers?: number;
}

/** What the server said when this device asked for a page. */
export interface PageAsk {
  requested_at: number;
  request?: number;
}

/**
 * True when a stored page was made for this request or a later one, so it is not something the
 * cloud already held. A PC program that does not say which request it answered is judged by the
 * times, both from the server's clock.
 */
export function answersAsk(page: Pick<OpenedPage, 'uploaded_at' | 'answers'>, ask: PageAsk): boolean {
  if (page.answers !== undefined && ask.request !== undefined) return page.answers >= ask.request;
  return page.uploaded_at >= ask.requested_at;
}

export interface MergedTurn {
  /** Index of the turn in the conversation, counted from the start. */
  index: number;
  turn: ConversationTurn;
}

export interface MergedConversation {
  /** In conversation order. */
  turns: MergedTurn[];
  /** The lowest turn index loaded, or null when nothing is loaded. */
  lowest: number | null;
  /** The conversation's length as the latest-uploaded page reported it, or null when nothing is loaded. */
  total: number | null;
  /** True when turns before the lowest loaded one exist. */
  hasEarlier: boolean;
}

export function mergePages(pages: readonly OpenedPage[]): MergedConversation {
  if (!pages.length) return { turns: [], lowest: null, total: null, hasEarlier: false };
  // A page with no turns at all is the PC saying it has none to give; it never takes away turns already read.
  const withTurns = pages.filter((p) => p.page.total > 0);
  if (withTurns.length) pages = withTurns;
  // Oldest upload first, so a later page overwrites what an earlier one said about the same index.
  const ordered = pages.map((p, i) => ({ p, i })).sort((a, b) => a.p.uploaded_at - b.p.uploaded_at || a.i - b.i);
  const byIndex = new Map<number, ConversationTurn>();
  for (const { p } of ordered) p.page.turns.forEach((turn, k) => byIndex.set(p.page.first + k, turn));
  const total = ordered[ordered.length - 1]!.p.page.total;
  const turns = [...byIndex.entries()]
    .filter(([index]) => index >= 0 && index < total)
    .sort((a, b) => a[0] - b[0])
    .map(([index, turn]) => ({ index, turn }));
  const lowest = turns.length ? turns[0]!.index : null;
  return { turns, lowest, total, hasEarlier: lowest !== null && lowest > 0 };
}

const HOME_RE = /(?:\b[A-Za-z]:|\/(?:mnt\/)?[A-Za-z](?=\/Users\/))?[\\/]+(?:Users|home)[\\/]+(?:[^\\/\n"'<>|:*?`]+(?=[\\/])|[^\\/\s"'<>|:*?`.,;)]+)/gi;

/**
 * The waiting question has the home folder written as "~" (the PC shortens it before upload) and a
 * long one ends in an ellipsis; the conversation page has neither. Both are compared in one form.
 */
const squash = (s: string) => s.replace(HOME_RE, '~').replace(/\s+/g, ' ').trim().replace(/\u2026$/, '').trim();

/**
 * True when `shown` (what a session page already shows as the agent's last message, which the PC
 * may have shortened) is the same text as the conversation's last agent turn (which can hold
 * several messages joined together). Used so the same words are not shown twice.
 */
export function isSameMessage(turnText: string, shown: string): boolean {
  const a = squash(turnText);
  const b = squash(shown);
  return a !== '' && b !== '' && (a.includes(b) || b.includes(a));
}
