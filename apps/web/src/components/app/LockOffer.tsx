'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { getDevices, PAIRED_EVENT } from '@/data/api';
import { dismissLockOffer, lockAvailable, lockOfferDismissed, turnLockOn } from '@/data/lock';
import { BRAND } from '@/lib/brand';
import { lockSnapshot, serverLockSnapshot, subscribeLock, unlockWords } from '@/lib/lock-state';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/icons';
import { useToast } from '@/components/ui/Toast';

/**
 * Offered to a paired device that has the lock off: right after it is paired, and once on its first
 * open. Gone for good once answered. The same control is in Settings.
 */
export function LockOffer() {
  const { status } = useSyncExternalStore(subscribeLock, lockSnapshot, serverLockSnapshot);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    if (status !== 'off') return;
    let live = true;
    const look = async () => {
      if (!(await lockAvailable())) return;
      const me = (await getDevices()).this_device;
      if (live) setDeviceId(me && !me.revoked && !lockOfferDismissed(me.device_id) ? me.device_id : null);
    };
    const run = () => void look().catch(() => undefined);
    run();
    window.addEventListener(PAIRED_EVENT, run);
    return () => {
      live = false;
      window.removeEventListener(PAIRED_EVENT, run);
    };
  }, [status]);

  if (status !== 'off' || !deviceId) return null;

  const close = () => {
    dismissLockOffer(deviceId);
    setDeviceId(null);
  };

  const turnOn = () => {
    setBusy(true);
    turnLockOn(deviceId)
      .catch((e: unknown) => toast({ title: 'Lock not turned on', description: e instanceof Error ? e.message : undefined, tone: 'error' }))
      .finally(() => setBusy(false));
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-gutter pt-3 md:px-8">
      <aside aria-label="Lock this device" className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-card sm:flex-row sm:items-center">
        <Icon name="key" size={20} className="hidden shrink-0 text-accent sm:block" />
        <p className="min-w-0 flex-1 text-sm font-medium text-ink">Lock {BRAND.name} on this device with {unlockWords()}</p>
        <div className="flex gap-2">
          <Button size="sm" variant="primary" loading={busy} onClick={turnOn}>
            Turn on
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
            Not now
          </Button>
        </div>
      </aside>
    </div>
  );
}
