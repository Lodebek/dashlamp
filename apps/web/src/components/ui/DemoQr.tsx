'use client';

import { demoAddress } from '@/lib/qr';
import { useOrigin } from '@/lib/use-origin';
import { useWide } from '@/lib/use-wide';
import { QrCode } from './QrCode';

/** On a computer's screen, the demonstration's address as a code for a phone's camera. */
export function DemoQr() {
  const origin = useOrigin();
  const wide = useWide();
  if (!wide || !origin) return null;
  return (
    <div className="w-40 shrink-0 rounded-2xl border border-line bg-surface p-3">
      <p className="mb-2 text-center text-xs font-semibold text-balance text-ink">Try it on your phone</p>
      <QrCode address={demoAddress(origin)} label="QR code that opens the demonstration on a phone" />
    </div>
  );
}
