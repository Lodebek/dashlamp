/**
 * Which events become a push, for one phone (attention contract, section 6). Pure: the caller
 * supplies the facts, this answers send / skip / defer. One row of the table per `reason`:
 *
 *   already_pushed   this phone was already told about this event             skip (nothing recorded)
 *   muted            the phone muted this session (a watch overrides a mute)   skip, final
 *   level_off        the level is switched off on this phone                  skip, final
 *   short_turn       level 2, and the turn ran 10 minutes or less             skip, final
 *   at_desk          level 2, and the person is not away                      skip, final
 *   waiting          level 1, person not away, waited under 10 minutes        defer (looked at again later)
 *   quiet_hours      inside this phone's quiet hours                          defer
 *   send_away        level 1, person away                                     send
 *   send_at_desk     level 1, person at the PC, and this phone asked to be told anyway   send
 *   send_waited      level 1, waited 10 minutes unanswered                    send
 *   send_long_turn   level 2, turn ran over 10 minutes and person away        send
 *
 * Level 1 is Needs you and Failed, and a New result on a watched session. Level 2 is a New result.
 * "Final" means the event is not looked at again for this phone; "defer" means it is, at the next sync.
 */
import { LONG_TURN_SECONDS } from '@dashlamp/core';
import type { NotifyPrefs } from '../api-types.js';
import { inQuietHours } from './prefs.js';

export type EventKind = 'needs' | 'failed' | 'new';

export interface DecideInput {
  kind: EventKind;
  /** The PC reports its person away from it. */
  away: boolean;
  /** Seconds since it started waiting or finished. */
  waitedSeconds: number;
  /** How long the finished turn ran; null if not known. */
  ranSeconds: number | null;
  watched: boolean;
  muted: boolean;
  prefs: NotifyPrefs;
  nowSec: number;
  alreadyPushed: boolean;
}

export type DecisionReason =
  | 'already_pushed'
  | 'muted'
  | 'level_off'
  | 'short_turn'
  | 'at_desk'
  | 'waiting'
  | 'quiet_hours'
  | 'send_away'
  | 'send_at_desk'
  | 'send_waited'
  | 'send_long_turn';

export interface Decision {
  action: 'send' | 'skip' | 'defer';
  level: 1 | 2;
  reason: DecisionReason;
}

export function decide(i: DecideInput): Decision {
  const level: 1 | 2 = i.kind === 'new' && !i.watched ? 2 : 1;
  const out = (action: Decision['action'], reason: DecisionReason): Decision => ({ action, level, reason });
  if (i.alreadyPushed) return out('skip', 'already_pushed');
  if (i.muted && !i.watched) return out('skip', 'muted');
  if (level === 1 ? !i.prefs.level1 : !i.prefs.level2) return out('skip', 'level_off');
  let reason: DecisionReason;
  if (level === 2) {
    if (i.ranSeconds === null || i.ranSeconds <= LONG_TURN_SECONDS) return out('skip', 'short_turn');
    if (!i.away) return out('skip', 'at_desk');
    reason = 'send_long_turn';
  } else if (i.away) {
    reason = 'send_away';
  } else if (i.prefs.atDesk) {
    reason = 'send_at_desk';
  } else if (i.waitedSeconds >= LONG_TURN_SECONDS) {
    reason = 'send_waited';
  } else {
    return out('defer', 'waiting');
  }
  if (inQuietHours(i.prefs.quiet, i.nowSec)) return out('defer', 'quiet_hours');
  return out('send', reason);
}
