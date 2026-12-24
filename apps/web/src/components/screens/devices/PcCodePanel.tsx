'use client';

import { useState } from 'react';
import type { PcView } from '@/data/types';
import { changedKeysWords } from '@/lib/pc-trust';
import { usePcTrust } from '@/lib/use-pc-trust';
import { Button } from '@/components/ui/Button';
import { PcCodeQuestion } from '@/components/ui/PcCode';

/** Under a computer on the Devices page: the code question, or what was answered. */
export function PcCodePanel({ pc }: { pc: PcView }) {
  const { trust, answer, compareAgain } = usePcTrust(pc.keys ? pc : undefined);
  // The question, and the request that opens a window on the computer, come only after a tap.
  const [comparing, setComparing] = useState(false);
  if (!trust || trust.state === 'no_keys') return null;
  if (trust.state === 'ask') {
    if (!comparing) {
      return (
        <div className="mt-3">
          <Button size="sm" onClick={() => setComparing(true)}>
            Compare codes with {pc.name}
          </Button>
        </div>
      );
    }
    return (
      <div className="mt-3 rounded-2xl border border-line bg-surface-2 p-4">
        <PcCodeQuestion
          pcDeviceId={pc.device_id}
          pcName={pc.name}
          code={trust.code}
          onAnswer={(yes) => {
            setComparing(false);
            void answer(yes);
          }}
        />
      </div>
    );
  }
  if (trust.state === 'pinned') {
    return <p className="mt-2 text-sm text-ink-2">You confirmed its code on this device. Files you add are sealed to it.</p>;
  }
  return (
    <div className="mt-3 flex flex-col items-start gap-2">
      <p role="status" className="text-sm font-medium text-ink">
        {trust.state === 'declined'
          ? `You said the code of ${pc.name} did not match, so files cannot be added to it from this device.`
          : changedKeysWords(pc.name).replace(' Compare the new code on the Devices page.', '')}
      </p>
      <Button
        size="sm"
        onClick={() => {
          setComparing(true);
          void compareAgain();
        }}
      >
        {trust.state === 'declined' ? 'Compare again' : 'Compare the new code'}
      </Button>
    </div>
  );
}
