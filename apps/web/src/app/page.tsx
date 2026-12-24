import Link from 'next/link';
import { Logo } from '@/components/app/Logo';
import { DemoQr } from '@/components/ui/DemoQr';
import { ButtonLink, buttonClasses } from '@/components/ui/Button';
import { HOSTED } from '@/lib/backend';
import { BRAND } from '@/lib/brand';

// Statically rendered at build time. This page makes no calls to any backend. All of its words are
// in the HTML, so it reads the same without JavaScript. The words are the owner's, from the demo and
// landing page contract; a test keeps them word for word (packages/e2e/test/demo.test.ts).
export const dynamic = 'force-static';

const BLOCKS = [
  ['It tells you.', 'Your phone buzzes when an agent has a question or has finished.'],
  ['You see what it did.', 'Read the conversation and open what it made, on whatever screen you have.'],
  ['You answer, it keeps going.', 'Type, talk or tap Allow. The work carries on at your desk as if you were sitting there.'],
] as const;

export default function LandingPage() {
  const repo = BRAND.repoUrl!;
  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <a href="#main" className="sr-only-focusable top-2 left-2 z-50 rounded-xl bg-accent px-4 py-3 font-semibold text-accent-ink">
        Skip to content
      </a>
      <header className="pt-safe">
        <div className="mx-auto flex h-16 max-w-5xl items-center px-gutter sm:px-6">
          <Link href="/" className="-m-1 rounded-xl p-1" aria-label={`${BRAND.name}, home`}>
            <Logo />
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        <section className="mx-auto flex max-w-5xl items-center justify-between gap-10 px-gutter pt-8 pb-14 sm:px-6 md:pt-14">
          <div>
            <h1 className="text-5xl leading-[1.05] font-bold tracking-tight text-balance text-ink sm:text-6xl lg:text-7xl">Approve anywhere.</h1>
            <p className="mt-5 max-w-xl text-xl text-pretty text-ink-2 sm:text-2xl">
              Your AI agents stop and wait for you. DashLamp lets them reach you wherever you are.
            </p>
            <div className="mt-8 flex flex-wrap items-start gap-3">
              <div className="flex flex-col items-center gap-1.5">
                <ButtonLink href="/demo" prefetch={false} variant="primary" size="lg" iconRight="arrowRight" aria-describedby="try-note">
                  Try it
                </ButtonLink>
                <span id="try-note" className="text-sm text-ink-2">
                  1 minute, no sign-up
                </span>
              </div>
              <a href={HOSTED ? '/sign-in?next=%2Fapp' : '/app'} className={buttonClasses('secondary', 'lg')}>
                Sign in
              </a>
            </div>
          </div>
          <DemoQr />
        </section>

        <section aria-label={BRAND.name} className="border-y border-line bg-surface">
          <ul className="mx-auto grid max-w-5xl gap-8 px-gutter py-12 sm:px-6 md:grid-cols-3">
            {BLOCKS.map(([heading, sentence]) => (
              <li key={heading}>
                <h2 className="text-xl font-bold tracking-tight text-ink">{heading}</h2>
                <p className="mt-2 text-lg text-pretty text-ink-2">{sentence}</p>
              </li>
            ))}
          </ul>
        </section>

        <div className="mx-auto max-w-5xl px-gutter py-14 text-center sm:px-6">
          <p className="text-2xl font-semibold text-balance text-ink sm:text-3xl">
            Start on your phone. Check it on your laptop. Finish at your desk. It is one conversation the whole way.
          </p>
          <p className="mt-10 text-sm text-pretty text-ink-2">
            Works with the AI coding tools already on your computer · Setup takes about two minutes ·{' '}
            <a href={repo} className="underline underline-offset-4 hover:text-ink">
              Open source
            </a>{' '}
            · Built on AWS Amplify for the Amplify Your Ideas Competition
          </p>
          <p className="mt-6 text-lg font-medium text-ink">Never let your location stop your momentum.</p>
        </div>
      </main>

      <footer className="border-t border-line pb-safe">
        <div className="mx-auto flex max-w-5xl flex-col gap-4 px-gutter py-8 text-sm text-ink-2 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-3">
            <Logo size={24} />
            <span>
              Made by{' '}
              <a href={BRAND.maker.url} className="font-medium text-ink underline-offset-4 hover:underline">
                {BRAND.maker.name}
              </a>
              .
            </span>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
            <Link href="/demo" prefetch={false} className="hover:text-ink">
              Demo
            </Link>
            <Link href="/privacy" className="hover:text-ink">
              Privacy
            </Link>
            <a href={repo} className="hover:text-ink">
              Source code
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
