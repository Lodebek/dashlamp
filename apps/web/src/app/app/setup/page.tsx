import type { Metadata } from 'next';
import { SetupContainer } from '@/components/screens/setup/SetupContainer';

export const metadata: Metadata = { title: 'Setup' };

export default function SetupPage() {
  return <SetupContainer />;
}
