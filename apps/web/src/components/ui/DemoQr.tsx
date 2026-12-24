'use client';

import { demoAddress } from '@/lib/qr';
import { useOrigin } from '@/lib/use-origin';
import { useWide } from '@/lib/use-wide';
import { QrCode } from './QrCode';

/** On a computer's screen, the demonstration's address as a code for a phone's camera. */
export function DemoQr({ compact = false }: { compact?: boolean }) {
  const origin = useOrigin();
  const wide = useWide();
  if (!wide || !origin) return null;
  if (compact) {
    return (
      <div className="rounded-xl border border-line bg-surface px-3 py-2.5">
        <QrCode address={demoAddress(origin)} label="QR code that opens the demonstration on a phone" aside="Try the demo on your phone" />
      </div>
    );
  }
  return (
    <div className="w-40 shrink-0 rounded-2xl border border-line bg-surface p-3">
      <p className="mb-2 text-center text-xs font-semibold text-balance text-ink">Try the demo on your phone</p>
      <QrCode address={demoAddress(origin)} label="QR code that opens the demonstration on a phone" />
    </div>
  );
}
