import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from '@/components/app/Logo';
import { BRAND } from '@/lib/brand';

// Statically rendered at build time. This page makes no calls to any backend.
export const dynamic = 'force-static';

export const metadata: Metadata = {
  title: `Privacy · ${BRAND.name}`,
  description: `What ${BRAND.name} stores, what it never sees, who can read it, and how long it is kept.`,
};

/**
 * Every statement on this page describes what the code does. When the code changes (a new table,
 * a new thing uploaded by the PC program, a different clean-up rule), change this page with it:
 * the tables are in /migrations, the clean-up rules in packages/server/src/data/maintenance.ts,
 * and what the PC uploads in packages/companion.
 */
const UPDATED = 'December 20, 2026';

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-10">
      <h2 id={id} className="text-xl font-semibold tracking-tight text-ink">
        {title}
      </h2>
      <div className="mt-3 flex flex-col gap-3 text-pretty text-ink-2">{children}</div>
    </section>
  );
}

function List({ children }: { children: ReactNode }) {
  return <ul className="flex list-disc flex-col gap-2 pl-5 marker:text-ink-3">{children}</ul>;
}

const strong = 'font-semibold text-ink';

export default function PrivacyPage() {
  return (
    <div className="min-h-dvh bg-canvas">
      <header className="border-b border-line/70 pt-safe">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-3 px-gutter sm:px-6">
          <Link href="/" className="-m-1 rounded-xl p-1" aria-label={`${BRAND.name}, home`}>
            <Logo />
          </Link>
          <Link href="/app" className="inline-flex h-11 items-center rounded-xl px-3 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink">
            Open the app
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-gutter pt-10 pb-16 sm:px-6">
        <h1 className="text-3xl font-bold tracking-tight text-ink sm:text-4xl">Privacy</h1>
        <p className="mt-3 text-sm text-ink-2">Last changed {UPDATED}.</p>
        <p className="mt-5 text-lg text-pretty text-ink-2">
          {BRAND.name} carries questions from the AI coding sessions on your PC to your phone, and your answers back. To do that, this site
          has to store some of what those sessions say. This page lists what is stored, what never leaves your devices, who can read it and
          how long it is kept.
        </p>

        <Section id="stored" title="What this site stores">
          <List>
            <li>
              <span className={strong}>Your account.</span> Your email address and sign-in record, held by the sign-in service of AWS
              Amplify, which hosts this site. Your password is checked there; {BRAND.name}&apos;s own code never sees it.
            </li>
            <li>
              <span className={strong}>Your devices.</span> For each PC and phone you pair: the name you see under Devices, the kind of
              system, when it was last in touch, and for a phone its public signing key. For a PC, a scrambled copy of its access token.
            </li>
            <li>
              <span className={strong}>Your sessions.</span> For each AI coding session your PC reports: its title, the name of the
              project folder, which tool it runs in, and whether it is working or waiting.
            </li>
            <li>
              <span className={strong}>What a waiting session said.</span> When a session waits for you, the PC uploads the end of what
              the agent said (up to 4,000 characters) and what it is asking to do, such as a command or the contents of a file it wants
              to write. The PC program removes things that look like passwords, keys and tokens before uploading, and tells you when it
              has. That check is a pattern match: it can miss a secret it does not recognise.
            </li>
            <li>
              <span className={strong}>Your replies.</span> The text you send, with your phone&apos;s signature, until your PC collects it.
            </li>
            <li>
              <span className={strong}>Rules, decisions and parked ideas</span> that you or your tools write here.
            </li>
            <li>
              <span className={strong}>A notification address,</span> if you turn notifications on: the address your browser gives this
              site so it can tell that device a session is waiting.
            </li>
            <li>
              <span className={strong}>A change counter.</span> One number for your account that goes up whenever something above
              changes. Your PC and your open pages read it to know when to look again, without signing in, using a key this site
              gives them. The number says that something changed and nothing about what.
            </li>
          </List>
        </Section>

        <Section id="never" title="What never leaves your devices">
          <List>
            <li>Your source files, and the full transcript of a session. Only the excerpt described above is uploaded.</li>
            <li>
              Your phone&apos;s private signing key. It is made in the browser on that device, it cannot be copied out, and this site only
              ever receives the public half.
            </li>
            <li>The list of phones your PC trusts. Your PC keeps that to itself.</li>
          </List>
        </Section>

        <Section id="who" title="Who can read it">
          <p>
            The text listed above is stored so that it can be shown to you. It is not hidden from the site itself: whoever runs this copy
            of {BRAND.name}, and AWS as its host, could read it. Other people who use this site cannot: every row belongs to one account,
            and every request is checked against the account that made it.
          </p>
          <p>
            What the site cannot do is act on your PC. It cannot run a command there, and it cannot make up an answer: your PC only accepts
            a reply that carries the signature of a phone you approved on that PC.
          </p>
          <p>
            Nothing is sold or shared, and there is no advertising or visitor tracking. Two outside services are involved: AWS, which hosts
            the site, its database and its sign-in; and, only if you turn notifications on, the notification service of your browser
            (Google, Apple or Mozilla), which delivers an encrypted notice to your device.
          </p>
        </Section>

        <Section id="kept" title="How long it is kept">
          <List>
            <li>What a waiting session said: until one day after the session stops waiting, then it is deleted.</li>
            <li>
              The text of a reply: removed as soon as your PC collects it, or when it expires uncollected. A record that a reply was sent,
              without its text, stays.
            </li>
            <li>Sessions: replaced each time your PC reports. A session your PC no longer lists is removed.</li>
            <li>A pairing code: an hour after it expires.</li>
            <li>Devices, rules, decisions and parked ideas: until you remove them.</li>
          </List>
        </Section>

        <Section id="browser" title="What is kept in your browser">
          <p>
            A sign-in cookie; your phone&apos;s signing key; and a few settings, such as light or dark and a reply you were still typing.
            Clearing this site&apos;s data in the browser removes them all, including the signing key, so that device would need to be
            paired again.
          </p>
        </Section>

        <Section id="remove" title="Removing your data">
          <p>
            Under Devices you can remove any PC or phone; a removed phone can no longer answer. Stopping the program on your PC stops
            uploads at once.
          </p>
          <p>
            There is no button yet that deletes a whole account. To have your account and everything stored under it deleted, ask{' '}
            <a href={BRAND.maker.url} className="font-medium text-ink underline underline-offset-4">
              {BRAND.maker.name}
            </a>
            .
          </p>
        </Section>

        <Section id="extension" title="The browser extension">
          <p>
            The optional toolbar light reads the list of your sessions that are waiting, from this site, using the sign-in your browser
            already has. Between reads it checks the change counter described above. In your browser&apos;s extension storage it keeps this
            site&apos;s address, the last list (each session&apos;s title, project, PC name, kind of wait and how long it has waited), which ones it has
            already notified you about, and the counter&apos;s key and number. It does not keep or show what a session asked, it cannot
            answer for you, and it does not read or change any other website. &quot;Remove access&quot; in its settings deletes all of
            that.
          </p>
        </Section>

        <Section id="who-runs" title="Who runs this">
          <p>
            {BRAND.name} is made by{' '}
            <a href={BRAND.maker.url} className="font-medium text-ink underline underline-offset-4">
              {BRAND.maker.name}
            </a>
            . A copy of {BRAND.name} at another address is run by whoever put it there. This page describes what the code does, not what
            they do with their database.
          </p>
        </Section>
      </main>
    </div>
  );
}
