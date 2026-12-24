import type { Metadata } from 'next';
import { DemoShell } from '@/components/demo/DemoShell';
import { CONTROLS } from '@/components/demo/strings';

// Built once, served as a file. The demonstration runs in the browser.
export const dynamic = 'force-static';

export const metadata: Metadata = {
  title: 'Try it',
  description: 'One conversation, started on a phone and finished at a desk. A one-minute demo with made-up work, no sign-up.',
};

export default function DemoPage() {
  return (
    <>
      <noscript>
        <p className="mx-auto max-w-md px-gutter py-10 text-ink">{CONTROLS.noScript}</p>
      </noscript>
      <DemoShell />
    </>
  );
}
