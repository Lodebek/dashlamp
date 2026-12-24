'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Card, SectionHeading } from '@/components/ui/Card';
import { clearSlowLoads, describeLoad, readSlowLoads, type LoadRecord } from '@/lib/slow-load';

/** The slow loads this device kept. Not shown when there are none. */
export function SlowLoadsCard() {
  const [records, setRecords] = useState<LoadRecord[]>([]);
  const [copied, setCopied] = useState<{ at: number; ok: boolean } | null>(null);
  useEffect(() => setRecords(readSlowLoads()), []);
  if (records.length === 0) return null;

  const copy = async (r: LoadRecord) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(r));
      setCopied({ at: r.at, ok: true });
    } catch {
      setCopied({ at: r.at, ok: false });
    }
  };

  return (
    <section aria-labelledby="slow-h" className="mt-8">
      <SectionHeading id="slow-h">Slow loads</SectionHeading>
      <Card className="flex flex-col gap-4">
        <p className="text-sm text-ink-2">Times this app was slow to open on this device. Kept here only; nothing is sent.</p>
        <ul className="flex flex-col gap-4">
          {records.map((r) => (
            <li key={r.at} className="flex flex-col items-start gap-2">
              <p className="text-sm text-ink">{describeLoad(r)}</p>
              <Button size="sm" icon="copy" onClick={() => void copy(r)}>
                {copied?.at === r.at ? (copied.ok ? 'Copied' : 'Could not copy') : 'Copy details'}
              </Button>
            </li>
          ))}
        </ul>
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={() => {
            clearSlowLoads();
            setRecords([]);
          }}
        >
          Clear
        </Button>
      </Card>
    </section>
  );
}
