/**
 * The pretend account the public demo holds in the page, in the shapes the app's real screens take,
 * and where its one story stands at the start of each step. Pure: no React, no network, no storage.
 */
import type { PcView, QueueItem, QueueView, SessionDetailView, SessionView, ThisDevice } from '@/data/types';
import type { AdapterId, ConversationTurn, SessionStatus, WaitSnapshot } from '@/lib/core';
import figures from './figures.json';
import { AGENT, DEVICE_OF, OTHERS, SESSION, TYPED, type Step } from './strings';

/** Shown as "AI coding session" (lib/brand.ts): the demo names no other company's product. */
const ADAPTER = 'demo' as AdapterId;

export const IDS = {
  desktop: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e01',
  laptop: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e02',
  device: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e03',
  session: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e0a',
  folder: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4ef1',
  otherFolder: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4ef2',
  request: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4eb1',
};

/** The deck as it stands: the first one, the same with the new figures, or in the company colors. */
export type Deck = 'first' | 'updated' | 'company';

export const DECK_FILES = { first: '/demo-files/quarterly-review.pdf', company: '/demo-files/quarterly-review-company-colors.pdf' };

/**
 * The first deck with the two figures changed, made from its own bytes: each change is the same
 * number of characters, so nothing in the file moves.
 */
export function updatedDeck(first: Uint8Array): Uint8Array<ArrayBuffer> {
  let text = '';
  for (const b of first) text += String.fromCharCode(b);
  for (const c of figures.changes) text = text.split(c.from).join(c.to);
  const { from, to } = figures.septemberBar;
  text = text.split(` 150 ${from} re f`).join(` 150 ${to} re f`);
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

/** Where the pretend session stands. */
export type Phase =
  /** Not asked yet. */
  | 'none'
  | 'working'
  /** Finished a turn, the result not yet read. */
  | 'finished'
  /** Finished and listening. */
  | 'listening'
  /** Asking "Replace the old ones?". */
  | 'replace';

export interface World {
  phase: Phase;
  turns: ConversationTurn[];
  deck: Deck | null;
  /** The turn the deck was made in (its index), so its card stands under it. */
  deckTurn: number;
  task: string;
}

export const you = (text: string, at: number, via: string): ConversationTurn => ({ who: 'you', text, at, via });
export const agent = (text: string, at: number, did?: string[]): ConversationTurn => ({ who: 'agent', text, at, ...(did ? { did } : {}) });

/** The conversation's turns in the order they are said; `t` is when the demo was opened. */
export function story(t: number) {
  const [month, total] = figures.changes as [(typeof figures.changes)[number], (typeof figures.changes)[number]];
  return {
    ask: you(TYPED.ask, t - 600, 'Phone'),
    onIt: agent(AGENT.onIt, t - 590),
    done: agent(AGENT.done, t - 520, ['Made the slides']),
    note: you(TYPED.note, t - 320, 'Laptop'),
    changed: agent(AGENT.changed(month, total), t - 300, ['Read three spreadsheets']),
    replaced: agent(AGENT.replaced, t - 260, ['Updated two slides']),
    colors: you(TYPED.colors, t - 140, 'Desktop'),
    recolored: agent(AGENT.recolored, t - 100, ['Changed the colors']),
  };
}

/** The account as it is when a step begins (what Back and Skip land on). */
export function worldAt(step: Step, t: number): World {
  const s = story(t);
  const first = [s.ask, s.onIt, s.done];
  const added = [...first, s.note, s.changed, s.replaced];
  switch (step) {
    case 1:
      return { phase: 'none', turns: [], deck: null, deckTurn: 0, task: '' };
    case 2:
      return { phase: 'finished', turns: first, deck: 'first', deckTurn: 2, task: '' };
    case 3:
      return { phase: 'listening', turns: first, deck: 'first', deckTurn: 2, task: '' };
    case 4:
      return { phase: 'listening', turns: added, deck: 'updated', deckTurn: 5, task: '' };
    case 5:
      return { phase: 'listening', turns: [...added, s.colors, s.recolored], deck: 'company', deckTurn: 7, task: '' };
  }
}

function pc(id: string, name: string, now: number): PcView {
  return { device_id: id, name, platform: 'other', paired_at: now - 86_400 * 40, last_sync_at: now, connection: 'online', away: true, revoked: false };
}

export const pcs = (now: number): PcView[] => [pc(IDS.desktop, SESSION.computer, now), pc(IDS.laptop, SESSION.otherComputer, now)];

function session(id: string, project: string, title: string, status: SessionStatus, updatedAt: number, more: Partial<SessionView> = {}): SessionView {
  return {
    session_id: id,
    adapter: ADAPTER,
    project_slug: project,
    title,
    status,
    updated_at: updatedAt,
    reports_unread: true,
    finished_at: null,
    unread_since: null,
    failed: false,
    ran_seconds: null,
    ready: false,
    ...more,
  };
}

function others(now: number): QueueItem[] {
  const row = (n: number, pcId: string, s: { project: string; title: string }, status: SessionStatus, ago: number, more: Partial<SessionView> = {}): QueueItem => ({
    session: session(`0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e1${n}`, s.project, s.title, status, now - ago, more),
    pc_device_id: pcId,
    wait: null,
  });
  return [
    row(1, IDS.laptop, OTHERS.working, 'WORKING', 40),
    row(2, IDS.desktop, OTHERS.fresh, 'IDLE', 900, { finished_at: now - 900, unread_since: now - 900, ran_seconds: 260 }),
    row(3, IDS.laptop, OTHERS.idle, 'IDLE', 5400, { finished_at: now - 5400, ran_seconds: 420 }),
    row(4, IDS.desktop, OTHERS.quiet, 'IDLE', 86_000, { finished_at: now - 86_000, ran_seconds: 180 }),
  ];
}

export function deckWait(world: World, now: number): WaitSnapshot | null {
  const base = { session_id: IDS.session, answerable: true, redactions: [], incomplete: false, opened_at: now - 20 };
  if (world.phase === 'replace') {
    const [month, total] = figures.changes as [(typeof figures.changes)[number], (typeof figures.changes)[number]];
    return {
      ...base,
      wait_event_id: '0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4ea2',
      kind: 'permission',
      assistant_excerpt: JSON.stringify({
        file_path: SESSION.deckName,
        content: `${month.what}: ${month.from} becomes ${month.to}\n${total.what}: ${total.from} becomes ${total.to}`,
      }),
      detail: { tool: 'Update the deck', summary: SESSION.deckName },
    };
  }
  if (world.phase === 'none') return null;
  const last = world.turns[world.turns.length - 1];
  return {
    ...base,
    wait_event_id: `0d3a1c5e-7b42-4f1a-9c0e-5a1b2c3d4e${world.phase === 'working' ? 'a0' : (world.deck ?? 'first') === 'first' ? 'a1' : 'a3'}`,
    kind: 'stop',
    assistant_excerpt: world.phase === 'working' || last?.who !== 'agent' ? '' : last.text,
    detail: {},
  };
}

export function deckSession(world: World, now: number): SessionView {
  const status: SessionStatus = world.phase === 'working' ? 'WORKING' : world.phase === 'replace' ? 'PERMISSION' : 'IDLE';
  const idle = status === 'IDLE';
  return session(IDS.session, SESSION.project, SESSION.title, status, now, {
    ...(world.task ? { current_task: world.task } : {}),
    ...(idle ? { finished_at: now - 30, ran_seconds: 75 } : {}),
    ...(world.phase === 'finished' ? { unread_since: now - 30 } : {}),
  });
}

export function queueView(world: World, now: number): QueueView {
  const mine: QueueItem[] = world.phase === 'none' ? [] : [{ session: deckSession(world, now), pc_device_id: IDS.desktop, wait: deckWait(world, now) }];
  return {
    server_time: now,
    backend: 'ok',
    pcs: pcs(now),
    items: [...mine, ...others(now)],
    proposed_decisions: 0,
    setup: { steps: [], done: 0, total: 0, sessions_seen: 5 },
    reach_recheck_at: null,
  };
}

export function detailView(world: World, now: number): SessionDetailView {
  return { server_time: now, session: deckSession(world, now), pc: pcs(now)[0]!, wait: deckWait(world, now), last_reply: null };
}

/** The device in the visitor's "hand" at this step, as the app knows its own. */
export function thisDevice(step: Step): ThisDevice {
  const name = { phone: 'Phone', laptop: 'Laptop', desktop: 'Desktop' }[DEVICE_OF[step]];
  return {
    device_id: IDS.device,
    kind: 'phone',
    name,
    fingerprint: '',
    public_key_jwk: { kty: 'EC', crv: 'P-256', x: '', y: '' },
    trusted_by: [SESSION.computer],
    untrusted_by: [],
    revoked: false,
  };
}
