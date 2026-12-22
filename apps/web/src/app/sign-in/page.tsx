import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { Logo } from '@/components/app/Logo';
import { SignInForm } from './SignInForm';

export const metadata: Metadata = {
  title: 'Sign in',
  // Nothing here is worth indexing, and the address can carry a return link.
  robots: { index: false, follow: false },
};

export default function SignInPage() {
  return (
    <main id="main" className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-8 px-gutter py-10">
      <Link href="/" className="-m-1 self-center rounded-xl p-1" aria-label="Home">
        <Logo />
      </Link>
      {/* The form reads the return link from the address, which is only known in the browser. */}
      <Suspense fallback={null}>
        <SignInForm />
      </Suspense>
    </main>
  );
}
