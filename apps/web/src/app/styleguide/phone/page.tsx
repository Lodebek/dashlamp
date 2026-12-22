import type { Metadata } from 'next';
import { PhonePreview } from './PhonePreview';

export const metadata: Metadata = {
  title: 'Phone preview',
  robots: { index: false, follow: false },
};

/** Review aid: shows any route of this app inside a 390 x 844 frame, in light or dark. */
export default function Page() {
  return <PhonePreview />;
}
