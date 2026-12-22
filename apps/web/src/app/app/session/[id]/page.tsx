import type { Metadata } from 'next';
import { SessionContainer } from '@/components/screens/session/SessionContainer';

export const metadata: Metadata = { title: 'Session' };

export default async function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SessionContainer key={id} id={id} />;
}
