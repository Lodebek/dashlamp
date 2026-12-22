'use client';

import { labelOf, listOf, statusLine, toneOf, type Row } from '@/lib/queue-groups';
import { StateChip } from '@/components/ui/StateChip';
import type { SessionMode } from '@/lib/notify-prefs';

export interface SessionNotify {
  mode: SessionMode;
  onMode: (mode: SessionMode) => void;
}

/** The session's state in words: the same chip and "why and since when" line as its Queue row. */
export function StateStrip({ row, now }: { row: Row; now: number }) {
  const list = listOf(row);
  const why = now ? statusLine(row, now, list) : null;
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <StateChip label={labelOf(row, list)} tone={toneOf(list)} />
      {why ? <p className="text-sm text-ink-2">{why}</p> : null}
    </div>
  );
}
