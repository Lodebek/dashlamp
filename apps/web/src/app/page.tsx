import Link from 'next/link';
import { Logo } from '@/components/app/Logo';
import { DemoQr } from '@/components/ui/DemoQr';
import { ButtonLink, buttonClasses } from '@/components/ui/Button';
import { HOSTED } from '@/lib/backend';
import { BRAND } from '@/lib/brand';

// Statically rendered at build time. This page makes no calls to any backend. All of its words are
// in the HTML, so it reads the same without JavaScript.
export const dynamic = 'force-static';

const BEATS = [
  'Your desktop runs the agents.',
  'Every screen controls them.',
  'The cloud relays. Your computer decides.',
] as const;

const WITHOUT = [
  'You kick off work in your IDE, step away, and come back hours later to a single waiting prompt.',
  'Six IDE windows sit open across two computers, and you have no idea which one stalled.',
  "Phone AI apps can't touch your repos or local files—and Remote Desktop on a phone is misery.",
] as const;

const WITH = [
  'Your phone buzzes and Windows alerts you the second an agent needs you, fails, or finishes.',
  'Open the exact same session on any screen, inspect the files it created, and drop in new ones.',
  'Start work on your desktop from your phone, refine it on your laptop, and ship from your big monitor.',
] as const;

const STEPS = [
  {
    title: '1. Know what needs you.',
    body: 'Every session shows up in one clear status: Needs you, Failed, New results, Working, or Idle. Your phone buzzes only when an agent actually waits on you.',
  },
  {
    title: '2. Pick up with zero lost history.',
    body: 'Scroll the full conversation, inspect PDFs and images your agent built, and drop files straight into the project folder from whatever screen is in front of you.',
  },
  {
    title: '3. Approve, steer, and ship.',
    body: 'Type, dictate, or tap Allow. Every reply, start, and file drop is signed on a device you trusted and verified by your computer before the agent sees it.',
  },
] as const;

const WORKS_WITH = [
  {
    title: 'Agentic IDEs',
    body: 'Visual Studio Code (Claude Code) and Google Antigravity, plus CLI sessions and browser chat status via our Chrome and Edge extension. Built with an adapter layer for other IDEs (Cursor, Codex, Copilot)—infrastructure in place, not yet tested.',
  },
  {
    title: 'Every screen',
    body: 'Phone, tablet, laptop, or desktop browser—installable straight to your home screen with push notifications.',
  },
  {
    title: 'AWS Amplify Gen 3',
    body: 'Hosted with managed Postgres and built-in sign-in. Your own copy runs on the $0 Basic plan.',
  },
] as const;

const FAQS = [
  {
    q: 'Why not just use the Claude or ChatGPT app on my phone?',
    a: "Phone chatbots live in an empty sandbox. They don't have your GitHub repos, your local folders, your build tools, or your open IDE sessions. DashLamp puts direct control of the AI running on your own computer in your pocket.",
  },
  {
    q: 'Why not just use Remote Desktop or SSH?',
    a: "Remote Desktop on a 6-inch screen is a pinch-zoom nightmare, and SSH won't notify you which of your six IDE windows stalled. DashLamp gives you a real mobile interface over the exact conversation—plus dictation, file previews, and push alerts.",
  },
  {
    q: 'Can your servers run commands on my computer?',
    a: 'No. Your computer only makes outbound HTTPS calls and only accepts actions signed by a device you manually approved by code. Try to forge an approval yourself in our live security test.',
  },
  {
    q: 'Does my source code get uploaded to the cloud?',
    a: "No. Source files stay on your machine. Conversations are sealed so only your trusted devices can read them, and images or PDFs an agent creates leave your computer—sealed—only while you're viewing that session.",
  },
  {
    q: 'What does it cost?',
    a: "DashLamp is free and MIT open source. Your own copy runs on AWS Amplify's $0 Basic plan (your AI tool subscriptions are separate).",
  },
] as const;

export default function LandingPage() {
  const repo = BRAND.repoUrl!;
  const signInHref = HOSTED ? '/sign-in?next=%2Fapp' : '/app';

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a href="#main" className="sr-only-focusable top-2 left-2 z-50 rounded-xl bg-accent px-4 py-3 font-semibold text-accent-ink">
        Skip to content
      </a>

      <header className="pt-safe">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-gutter sm:px-6">
          <Link href="/" className="-m-1 rounded-xl p-1" aria-label={`${BRAND.name}, home`}>
            <Logo />
          </Link>
          <nav aria-label="Primary" className="flex items-center gap-4 text-sm font-medium text-ink-2 sm:gap-6">
            <Link href="/demo" prefetch={false} className="hover:text-ink">
              Demo
            </Link>
            <Link href="/demo/proof" prefetch={false} className="hidden hover:text-ink sm:inline">
              Security
            </Link>
            <a href={signInHref} className="hover:text-ink">
              Sign in
            </a>
          </nav>
        </div>
      </header>

      <main id="main" className="flex-1">
        {/* Hero */}
        <section className="mx-auto max-w-6xl px-gutter pt-8 pb-14 sm:px-6 md:pt-12 md:pb-16">
          <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,480px)_minmax(0,1fr)] lg:gap-12">
            <div>
              <p className="text-xs font-bold tracking-[0.1em] text-accent sm:text-[13px]">YOUR AGENTIC IDES · PHONE, LAPTOP, DESKTOP</p>
              <h1 className="mt-4 text-4xl leading-[1.06] font-bold tracking-tight text-balance text-ink sm:text-5xl lg:text-[56px]">
                Control your agentic IDEs from anywhere.
              </h1>
              <p className="mt-5 text-lg text-pretty text-ink-2 sm:text-xl">
                Phone AI apps don&apos;t have your repos, your files, or your IDE. DashLamp turns your phone, laptop, or any browser into a live
                terminal to the agents running on your real computers—full history, live files, zero lost momentum.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <ButtonLink href="/demo" prefetch={false} variant="primary" size="lg" iconRight="arrowRight" className="w-full sm:w-auto">
                  Try the 60-second demo
                </ButtonLink>
                <a href={signInHref} className={`${buttonClasses('secondary', 'lg')} w-full sm:w-auto`}>
                  Sign in
                </a>
              </div>
              <p className="mt-4 text-sm text-pretty text-ink-2">No sign-up to try · Free &amp; MIT open source · Your computer stays in charge</p>
            </div>

            <div className="min-w-0">
              <div className="relative pb-8 sm:pb-10">
                <div className="ml-[10%] rounded-xl bg-[#22262c] p-2 shadow-card sm:ml-[13%] sm:rounded-2xl sm:p-2.5">
                  <img
                    src="/landing/desktop.png"
                    alt="DashLamp desktop view showing a live conversation with a quarterly review PDF preview"
                    className="block w-full rounded-t-md sm:rounded-t-lg"
                  />
                  <div className="relative overflow-hidden rounded-b-md border-t-2 border-amber bg-[#f3f3f3] pl-[21%] shadow-[0_0_18px_2px_rgb(240_180_63_/_0.6)] sm:rounded-b-lg">
                    <img
                      src="/landing/strip-one.png"
                      alt="Amberlight strip showing active and waiting AI sessions along the desktop screen edge"
                      className="block w-full"
                    />
                  </div>
                </div>
                <div className="ml-[44%] h-2.5 w-[22%] rounded-b-lg bg-[#3a3f47] sm:ml-[46%] sm:h-3" />
                <div className="absolute bottom-0 left-0 w-[34%] max-w-[210px] rounded-[20px] bg-[#22262c] p-1.5 shadow-[0_18px_40px_-10px_rgb(22_24_27_/_0.45)] sm:w-[29%] sm:rounded-[26px] sm:p-2">
                  <img
                    src="/landing/phone.png"
                    alt="DashLamp phone view open to the exact same live conversation and PDF preview"
                    className="block w-full rounded-[15px] sm:rounded-[20px]"
                  />
                </div>
              </div>
              <div className="mt-4 flex justify-end">
                <DemoQr compact />
              </div>
            </div>
          </div>
        </section>

        {/* Three-Beat Promise Strip */}
        <section aria-label="Core promise" className="border-y border-line bg-surface">
          <ul className="mx-auto grid max-w-6xl gap-4 px-gutter py-7 text-center text-lg font-bold tracking-tight text-ink sm:px-6 md:grid-cols-3 md:gap-6 md:text-xl">
            {BEATS.map((beat) => (
              <li key={beat}>{beat}</li>
            ))}
          </ul>
        </section>

        {/* The Problem: Before / After */}
        <section aria-labelledby="problem-heading" className="mx-auto max-w-5xl px-gutter py-16 sm:px-6 md:py-20">
          <h2 id="problem-heading" className="mx-auto max-w-2xl text-center text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl">
            An idle agent looks just like a busy one.
          </h2>
          <div className="mt-10 grid gap-6 md:grid-cols-2">
            <div className="rounded-2xl border border-line bg-surface-2 p-6 sm:p-8">
              <h3 className="text-xl font-bold tracking-tight text-ink">Without DashLamp</h3>
              <ul className="mt-5 divide-y divide-line">
                {WITHOUT.map((item) => (
                  <li key={item} className="relative py-3.5 pl-7 text-pretty text-ink-2">
                    <span aria-hidden="true" className="absolute top-3.5 left-0 font-bold text-red-strong">
                      &#x2715;
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-2xl border-2 border-accent bg-surface p-6 shadow-card sm:p-8">
              <h3 className="text-xl font-bold tracking-tight text-ink">With DashLamp</h3>
              <ul className="mt-5 divide-y divide-line">
                {WITH.map((item) => (
                  <li key={item} className="relative py-3.5 pl-7 text-pretty text-ink">
                    <span aria-hidden="true" className="absolute top-3.5 left-0 font-bold text-green-strong">
                      &#x2713;
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* How It Works */}
        <section aria-labelledby="how-heading" className="border-y border-line bg-surface py-16 md:py-20">
          <div className="mx-auto max-w-6xl px-gutter sm:px-6">
            <h2 id="how-heading" className="mx-auto max-w-2xl text-center text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl">
              Every device plays to its strength.
            </h2>
            <div className="mt-10 grid gap-6 md:grid-cols-3">
              {STEPS.map((step) => (
                <div key={step.title} className="rounded-2xl border border-line bg-canvas p-6 sm:p-7">
                  <h3 className="text-xl leading-snug font-bold tracking-tight text-ink">{step.title}</h3>
                  <p className="mt-3 text-pretty text-ink-2">{step.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Amberlight + DashLamp */}
        <section aria-labelledby="amberlight-heading" className="mx-auto max-w-5xl px-gutter py-16 text-center sm:px-6 md:py-20">
          <h2 id="amberlight-heading" className="mx-auto max-w-2xl text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl">
            At your desk: Amberlight. Everywhere else: DashLamp.
          </h2>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-pretty text-ink-2">
            At your desk, our open-source Windows strip Amberlight keeps every local and remote IDE session lined up along the edge of your screen.
            Click a local chip to jump to its window. Click a remote chip—or pick up your phone—and DashLamp opens the live session.
          </p>
          <div className="mt-10 overflow-hidden rounded-2xl border border-line bg-surface p-3 shadow-card sm:p-5">
            <img
              src="/landing/strip.png"
              alt="Amberlight screen-edge strip showing active AI coding sessions"
              className="block w-full rounded-lg"
            />
          </div>
          <p className="mt-7">
            <a href="https://github.com/Lodebek/Amberlight" className="font-semibold text-accent underline underline-offset-4 hover:text-ink">
              See Amberlight on GitHub
            </a>
          </p>
        </section>

        {/* Works With */}
        <section aria-labelledby="works-heading" className="border-y border-line bg-surface py-16 md:py-20">
          <div className="mx-auto max-w-6xl px-gutter sm:px-6">
            <h2 id="works-heading" className="mx-auto max-w-2xl text-center text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl">
              Built for the agentic IDEs on your machine.
            </h2>
            <ul className="mt-10 grid gap-6 md:grid-cols-3">
              {WORKS_WITH.map((item) => (
                <li key={item.title} className="rounded-2xl border border-line bg-canvas p-6 sm:p-7">
                  <h3 className="text-xl font-bold tracking-tight text-ink">{item.title}</h3>
                  <p className="mt-3 text-pretty text-ink-2">{item.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Security */}
        <section aria-labelledby="security-heading" className="mx-auto max-w-4xl px-gutter py-16 text-center sm:px-6 md:py-20">
          <h2 id="security-heading" className="mx-auto max-w-2xl text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl">
            The cloud relays the message. It can never fake one.
          </h2>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-pretty text-ink-2">
            Every trusted device is verified once by comparing a short code on both screens. Conversations and files are sealed end-to-end. Even if
            our servers were compromised, nobody can forge an approval or run a command on your computer. Add bank-style fingerprint or face unlock
            with a 5-minute idle lock and extra checks for high-risk actions.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <ButtonLink href="/demo/proof" prefetch={false} variant="secondary" size="lg">
              Try to fake an approval
            </ButtonLink>
            <a
              href={`${repo}/blob/main/docs/ARCHITECTURE.md`}
              className="font-semibold text-accent underline underline-offset-4 hover:text-ink"
            >
              Read the security architecture
            </a>
          </div>
        </section>

        {/* Questions / FAQ */}
        <section aria-labelledby="faq-heading" className="border-y border-line bg-surface py-16 md:py-20">
          <div className="mx-auto max-w-3xl px-gutter sm:px-6">
            <h2 id="faq-heading" className="text-2xl font-bold tracking-tight text-ink sm:text-3xl">
              Questions
            </h2>
            <div className="mt-6 divide-y divide-line border-y border-line">
              {FAQS.map((item) => (
                <details key={item.q} open className="py-5">
                  <summary className="cursor-pointer list-none text-lg font-bold tracking-tight text-ink">{item.q}</summary>
                  <p className="mt-2.5 text-pretty text-ink-2">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Signature Close */}
        <section className="mx-auto max-w-4xl px-gutter py-20 text-center sm:px-6 md:py-24">
          <p className="text-4xl leading-[1.1] font-bold tracking-tight text-balance text-ink sm:text-5xl">Stop commuting back to your desk.</p>
          <p className="mt-4 text-xl text-pretty text-ink-2">Never let your location stop your forward momentum.</p>
          <div className="mt-9 flex flex-wrap items-center justify-center gap-5">
            <ButtonLink href="/demo" prefetch={false} variant="primary" size="lg" iconRight="arrowRight">
              Try the 60-second demo
            </ButtonLink>
            <Link href="/app/setup" className="font-semibold text-accent underline underline-offset-4 hover:text-ink">
              Set up your own copy
            </Link>
            <a href={repo} className="font-semibold text-accent underline underline-offset-4 hover:text-ink">
              View source on GitHub
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-line pb-safe">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-gutter py-8 text-sm text-ink-2 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Logo size={24} />
            <span>
              Made by{' '}
              <a href={BRAND.maker.url} className="font-medium text-ink underline-offset-4 hover:underline">
                {BRAND.maker.name}
              </a>
              . MIT Open Source · Built on AWS Amplify for the Amplify Your Ideas Competition
            </span>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
            <Link href="/demo" prefetch={false} className="hover:text-ink">
              Demo
            </Link>
            <Link href="/demo/proof" prefetch={false} className="hover:text-ink">
              Security proof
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
