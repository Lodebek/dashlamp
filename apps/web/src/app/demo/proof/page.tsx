import type { Metadata } from 'next';
import { Proof } from '@/components/demo-proof/Proof';

export const dynamic = 'force-static';

export const metadata: Metadata = {
  title: 'Try to fake an approval',
  description: 'Assume our servers were breached right now. Try sending a forged Allow to your computer and watch it get blocked.',
};

export default function ProofPage() {
  return <Proof />;
}
