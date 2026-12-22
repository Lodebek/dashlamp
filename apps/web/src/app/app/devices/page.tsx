import type { Metadata } from 'next';
import { DevicesContainer } from '@/components/screens/devices/DevicesContainer';

export const metadata: Metadata = { title: 'Devices' };

export default function DevicesPage() {
  return <DevicesContainer />;
}
