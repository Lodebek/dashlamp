import type { Metadata } from 'next';
import { DecisionsContainer } from '@/components/screens/decisions/DecisionsContainer';

export const metadata: Metadata = { title: 'Decisions' };

export default function DecisionsPage() {
  return <DecisionsContainer />;
}
