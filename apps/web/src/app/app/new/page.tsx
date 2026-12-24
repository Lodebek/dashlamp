import type { Metadata } from 'next';
import { NewSessionContainer } from '@/components/screens/start/NewSessionContainer';

export const metadata: Metadata = { title: 'New session' };

export default function NewSessionPage() {
  return <NewSessionContainer />;
}
