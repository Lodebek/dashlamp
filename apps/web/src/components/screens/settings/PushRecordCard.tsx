'use client';

import { useEffect, useState } from 'react';
import { Card, SectionHeading } from '@/components/ui/Card';
import { describePushRecord, onPushRecord, readPushRecord, type PushRecordEntry } from '@/lib/push-record';

const ROWS = 10;

/** What became of the notifications this device received. Not shown when nothing is kept. */
export function PushRecordCard() {
  const [entries, setEntries] = useState<PushRecordEntry[]>([]);
  useEffect(() => {
    let gone = false;
    const read = () =>
      void readPushRecord().then((all) => {
        if (!gone) setEntries(all.slice(0, ROWS));
      });
    read();
    // The worker may have added lines while the app was away, and the tidying on open adds its own.
    const off = onPushRecord(read);
    document.addEventListener('visibilitychange', read);
    return () => {
      gone = true;
      off();
      document.removeEventListener('visibilitychange', read);
    };
  }, []);
  if (entries.length === 0) return null;

  return (
    <section aria-labelledby="push-record-h" className="mt-8">
      <SectionHeading id="push-record-h">Notifications this device received</SectionHeading>
      <Card className="flex flex-col gap-4">
        <p className="text-sm text-ink-2">Kept on this device only.</p>
        <ul className="flex flex-col gap-2">
          {entries.map((e, i) => (
            <li key={`${e.at}-${i}`} className="text-sm text-ink">
              {describePushRecord(e)}
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
