import type { Metadata } from 'next';
import { DemoApp } from '@/components/demo/DemoApp';

export const dynamic = 'force-static';

// The app screen of the demo, shown inside /demo's frame.
export const metadata: Metadata = { title: 'Demo screen', robots: { index: false, follow: false } };

export default function DemoScreenPage() {
  return <DemoApp />;
}
