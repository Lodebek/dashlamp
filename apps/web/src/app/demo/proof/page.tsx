import type { Metadata } from 'next';
import { Proof } from '@/components/demo-proof/Proof';

export const dynamic = 'force-static';

export const metadata: Metadata = {
  title: 'Could someone else answer for you?',
  description: 'Pretend our servers were broken into, send a fake Allow, and watch it be refused.',
};

export default function ProofPage() {
  return <Proof />;
}
