'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { getDevices } from '@/data/api';
import { lockAvailable, setLockIdle, turnLockOff, turnLockOn } from '@/data/lock';
import { BRAND } from '@/lib/brand';
import { lockSnapshot, serverLockSnapshot, subscribeLock, unlockWords } from '@/lib/lock-state';
import { Card, SectionHeading } from '@/components/ui/Card';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { SettingRow } from '@/components/ui/SettingRow';

/** The one switch for the fingerprint or face lock of this device. */
export function LockSettings() {
  const { status, record } = useSyncExternalStore(subscribeLock, lockSnapshot, serverLockSnapshot);
  const [device, setDevice] = useState<{ id: string | null; available: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const on = status !== 'off';

  useEffect(() => {
    let live = true;
    Promise.all([lockAvailable(), getDevices()])
      .then(([available, view]) => {
        const me = view.this_device;
        if (live) setDevice({ id: me && !me.revoked ? me.device_id : null, available });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  if (!device) return null;
  const words = unlockWords();
  const windows = words === 'Windows Hello';

  const run = (step: Promise<void>) => {
    setBusy(true);
    setProblem(null);
    step.catch((e: unknown) => setProblem(e instanceof Error ? e.message : 'That did not work. Try again.')).finally(() => setBusy(false));
  };

  const hint = on
    ? `On this device: ${BRAND.name} opens locked and locks again when unused, like a banking app.`
    : !device.available
      ? windows
        ? 'Windows Hello is not set up for this browser, so it cannot be locked. Pairing and rule changes still ask for a recent sign-in.'
        : 'This device has no fingerprint or face this browser can use, so it cannot be locked. Pairing and rule changes still ask for a recent sign-in.'
      : !device.id
        ? 'Pair this device first, on the Devices page.'
        : `On this device: open ${BRAND.name} with ${words}, like a banking app.`;

  return (
    <section aria-labelledby="lock-h" className="mt-8">
      <SectionHeading id="lock-h">Lock</SectionHeading>
      <Card className="flex flex-col gap-3">
        <SettingRow
          label={`Lock with ${words}`}
          hint={hint}
          checked={on}
          disabled={busy || (!on && (!device.available || !device.id))}
          onChange={(next) => run(next ? turnLockOn(device.id!) : turnLockOff())}
        />
        {on && record ? (
          <SegmentedControl
            label="Lock when unused for"
            hideLabel={false}
            disabled={busy}
            options={[
              { value: '300', label: '5 min' },
              { value: '600', label: '10 min' },
              { value: '900', label: '15 min' },
            ]}
            value={String(record.idle_seconds)}
            onChange={(v) => run(setLockIdle(Number(v)))}
          />
        ) : null}
        {problem ? (
          <p role="alert" className="text-sm text-red-strong">
            {problem}
          </p>
        ) : null}
      </Card>
    </section>
  );
}
