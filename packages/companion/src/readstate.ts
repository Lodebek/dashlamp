/**
 * The read state of finished sessions: which results are unread (the attention contract, sections 2
 * to 5). One module, two backings:
 *
 *  - Amberlight, for any session it lists: unread is its own record (state done or failed with no exact
 *    session and ts line in seen.txt). DashLamp never writes seen.txt; to mark something it drops a
 *    request into the `marks` folder beside it (`read <session> <ts>` or `unread <session> <ts>`,
 *    written under a temporary name and renamed into place) and Amberlight applies it at its next scan.
 *    Until Amberlight catches up, the request is remembered here so a phone read looks instant.
 *  - DashLamp's own record, for sessions its own hooks track that Amberlight does not list: unread from
 *    the finish until a new prompt, a phone read, or Mark read. It lives on the session's record, so it
 *    survives a restart of this program.
 *
 * A mark that arrives from the cloud (a ReadMark) is accepted only for a session this PC knows and
 * the finish it currently has, changes the unread mark and nothing else, never touches Needs you,
 * and is rate-limited and logged (ids and outcomes only).
 */
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ReadMark } from '@dashlamp/core';
import { READ_MARK_MAX_AGE_SECONDS, READ_MARK_MAX_PER_MINUTE } from './core.js';
import { finishedAtOf, type AmberlightWatcher, type SeenEntry } from './amberlight.js';
import { writeFileAtomic } from './fsutil.js';
import type { Logger } from './log.js';
import type { SessionRecord } from './stores.js';

export interface ReadView {
  /** When the latest turn finished or failed; null while the session is working, asking, or has never run. */
  finishedAt: number | null;
  unread: boolean;
  failed: boolean;
  /** Seconds the finished turn ran. */
  ran: number | null;
  /** Open and never given a turn. */
  ready: boolean;
}

export type MarkOutcome = 'applied' | 'duplicate' | 'unknown_session' | 'stale_finish' | 'not_markable' | 'rate_limited';

interface Pending {
  read: boolean;
  rawTs: number;
  at: number;
}

export interface ReadStateOptions {
  amber: AmberlightWatcher | null;
  /** The sessions this PC's own hooks track. */
  sessions: () => Iterable<SessionRecord>;
  /** Milliseconds. */
  clock: () => number;
  log: Logger;
  /** Something about a session's own record changed (so it is saved and synced). */
  onOwnChange: () => void;
}

export class ReadState {
  private readonly pending = new Map<string, Pending>();
  private readonly applied: string[] = [];
  private readonly appliedAt: number[] = [];

  constructor(private readonly o: ReadStateOptions) {}

  // ---- own record (hooked sessions Amberlight does not list) ----

  /** A turn finished (not one that asks: that is Needs you, which is not unread). */
  ownFinish(s: SessionRecord, nowSec: number, asked: boolean): void {
    s.finished_at = nowSec;
    s.unread = !asked;
    if (s.turn_started_at !== undefined) s.ran_seconds = Math.max(0, nowSec - s.turn_started_at);
    delete s.turn_started_at;
    this.o.onOwnChange();
  }

  /** A new prompt: the session is working again, and the old finish is no longer anyone's to read. */
  ownPrompt(s: SessionRecord, nowSec: number): void {
    s.prompted = true;
    s.turn_started_at = nowSec;
    s.unread = false;
    delete s.finished_at;
    delete s.ran_seconds;
    this.o.onOwnChange();
  }

  // ---- views ----

  /** The entry Amberlight lists for a session, if it does: by its own id, or for a hooked session by the tool's id (`key`). */
  private amberEntry(sessionId: string, hookedKey?: string): SeenEntry | undefined {
    const all = this.o.amber?.entries() ?? [];
    if (hookedKey !== undefined) return all.find((e) => `${e.adapter}:${e.session_id}` === hookedKey);
    return all.find((e) => e.session_id === sessionId);
  }

  /** Amberlight's record of an entry, with a request just made but not yet applied laid over it. */
  amberView(e: SeenEntry): ReadView {
    const finishedAt = finishedAtOf(e);
    const base = { failed: e.state === 'failed', ran: finishedAt !== null ? e.ran : null, ready: e.label === 'READY' };
    if (finishedAt === null || e.asks) return { ...base, finishedAt, unread: false };
    const p = this.pending.get(e.amberId);
    if (p) {
      const expired = (this.o.clock() - p.at) / 1000 > READ_MARK_MAX_AGE_SECONDS;
      if (p.rawTs !== e.rawTs || expired || e.amberUnread === !p.read) this.pending.delete(e.amberId);
      else return { ...base, finishedAt, unread: !p.read };
    }
    return { ...base, finishedAt, unread: e.amberUnread };
  }

  /** What a hooked session's read state is: Amberlight's word when it lists the session, else the own record. */
  hookedView(s: SessionRecord): ReadView {
    const e = this.amberEntry(s.session_id, s.key);
    if (e) return this.amberView(e);
    return { finishedAt: s.finished_at ?? null, unread: s.unread === true, failed: false, ran: s.ran_seconds ?? null, ready: s.prompted === false && s.finished_at === undefined };
  }

  // ---- marks from a phone ----

  private rateOk(): boolean {
    const now = this.o.clock();
    while (this.appliedAt.length > 0 && now - this.appliedAt[0]! > 60_000) this.appliedAt.shift();
    return this.appliedAt.length < READ_MARK_MAX_PER_MINUTE;
  }

  /** Whether this mark id was applied already (by this run, or restored from the saved list). */
  remember(ids: readonly string[]): void {
    for (const id of ids) if (!this.applied.includes(id)) this.applied.push(id);
    while (this.applied.length > 100) this.applied.shift();
  }

  appliedIds(): string[] {
    return [...this.applied];
  }

  apply(m: ReadMark): MarkOutcome {
    const outcome = this.decide(m);
    this.o.log.info('read_mark', { mark_id: m.mark_id, session_id: m.session_id, action: m.action, outcome });
    return outcome;
  }

  private decide(m: ReadMark): MarkOutcome {
    if (this.applied.includes(m.mark_id)) return 'duplicate';
    const read = m.action === 'read';
    const hooked = [...this.o.sessions()].find((s) => s.session_id === m.session_id);
    const amber = hooked ? this.amberEntry(m.session_id, hooked.key) : this.amberEntry(m.session_id);
    if (!hooked && !amber) return 'unknown_session';
    if (!this.rateOk()) return 'rate_limited';
    const done = (outcome: MarkOutcome): MarkOutcome => {
      this.remember([m.mark_id]);
      this.appliedAt.push(this.o.clock());
      return outcome;
    };
    if (amber) {
      const finished = finishedAtOf(amber);
      // Only an idle finish or failure: never asking, working, or a session that has not finished.
      if (finished === null || amber.asks || amber.label === 'NEEDS YOU') return done('not_markable');
      if (finished !== m.finished_at) return done('stale_finish');
      this.request(amber, read);
      return done('applied');
    }
    const s = hooked!;
    if (s.status !== 'IDLE' || s.finished_at === undefined) return done('not_markable');
    if (s.finished_at !== m.finished_at) return done('stale_finish');
    s.unread = !read;
    this.o.onOwnChange();
    return done('applied');
  }

  /** Marks one of Amberlight's entries from this PC (also what a "mark read" command would use). */
  request(e: SeenEntry, read: boolean): void {
    const dir = path.join(path.dirname(e.dir), 'marks');
    try {
      writeFileAtomic(path.join(dir, `${randomUUID()}.txt`), `${read ? 'read' : 'unread'} ${e.amberId} ${e.rawTs}\n`);
      this.pending.set(e.amberId, { read, rawTs: e.rawTs, at: this.o.clock() });
    } catch {
      this.o.log.warn('mark_request_failed', { session_id: e.session_id });
    }
  }

  /** Is a request of ours still waiting for Amberlight? (For tests and the status command.) */
  get waiting(): number {
    return this.pending.size;
  }
}
