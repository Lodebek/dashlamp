import type { Metadata } from 'next';
import { DemoShell } from '@/components/demo/DemoShell';
import { CONTROLS } from '@/components/demo/strings';

// Built once, served as a file. The demonstration runs in the browser.
export const dynamic = 'force-static';

export const metadata: Metadata = {
  title: '60-second demo',
  description: 'Control an AI session across your phone, laptop, and desktop as one live thread. No sign-up required.',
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
