import type { Metadata } from 'next';
import { RulesContainer } from '@/components/screens/rules/RulesContainer';

export const metadata: Metadata = { title: 'Rules' };

export default function RulesPage() {
  return <RulesContainer />;
}
