import type { Metadata } from 'next';
import { QueueContainer } from '@/components/screens/queue/QueueContainer';

export const metadata: Metadata = { title: 'Queue' };

export default function QueuePage() {
  return <QueueContainer />;
}
