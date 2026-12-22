import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AppDataProvider } from '@/components/app/AppData';
import { AppShell } from '@/components/app/AppShell';
import { ToastProvider } from '@/components/ui/Toast';

export const metadata: Metadata = {
  // The signed-in app is private; keep it out of search results.
  robots: { index: false, follow: false },
};

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <AppDataProvider>
        <AppShell>{children}</AppShell>
      </AppDataProvider>
    </ToastProvider>
  );
}
