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
const UPDATED = 'December 23, 2026';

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
              system, when it was last in touch, and for a phone the public halves of its signing key and its reading key (the key that
              opens conversations). For a PC, a scrambled copy of its access token and the public halves of its own signing key
              and opening key.
            </li>
            <li>
              <span className={strong}>Your sessions.</span> For each AI coding session your PC reports: its title, the name of the
              project folder, which tool it runs in, whether it is working or waiting, and the start of your latest message to it (up to
              140 characters). The title can be the first line of something you typed.
            </li>
            <li>
              <span className={strong}>Your browser chat tabs,</span> only if you switch them on in the browser extension: for each open
              tab on a site you chose, the site&apos;s name, the tab&apos;s title, whether a reply is being written or has finished, the
              browser and the computer name you gave it. Never what was typed or answered.
            </li>
            <li>
              <span className={strong}>What a waiting session said.</span> When a session waits for you, the PC uploads the end of what
              the agent said (up to 4,000 characters) and what it is asking to do, such as a command or the contents of a file it wants
              to write. The PC program removes things that look like passwords, keys and tokens before uploading, and tells you when it
              has. That check is a pattern match: it can miss a secret it does not recognise.
            </li>
            <li>
              <span className={strong}>Conversation pages, sealed.</span> When one of your trusted devices asks to read a
              session&apos;s conversation, your PC sends part of it: what you and the agent wrote, and a short line for each thing the
              agent did. The PC program first removes the secrets it recognises. It then locks the page so that only the devices you
              approved on that PC can open it. This site stores the locked page and cannot read it. A device can ask for earlier pages
              too.
            </li>
            <li>
              <span className={strong}>Files a session made, sealed.</span> When the agent finishes, your PC sends a list of the files
              made or changed in that session&apos;s folder during the turn: each name, size and kind. The list is locked the same way as
              a conversation page. A file itself leaves your PC, sealed, only when one of your trusted devices has that
              conversation on screen: a device showing it fetches small pictures and PDFs (up to 3 MB, three each time you visit) to
              show a preview, unless you turn &ldquo;Preview files automatically&rdquo; off in Settings, and fetches any other when you
              open it. Only a picture or a PDF of at most 10 MB is ever sent, locked for your trusted devices. This site cannot read the names or the files; it can see how many
              pieces there are and how big they are. The PC program cannot remove secrets from inside a picture or a PDF. It never
              lists or sends .env files, key, certificate or password files, CLAUDE.md, AGENTS.md or .mcp.json, or anything outside
              the session&apos;s folder.
            </li>
            <li>
              <span className={strong}>Files you add to a session, sealed.</span> When you press Sign and send, your device locks
              each file, its name and your note to your computer. Added files are sealed to your computer; this site cannot read
              them. It can see which PC and session they are for, how many there are, how big each is, when, and how it ended.
              Your computer writes them into a folder named dashlamp-inbox inside the session&apos;s own folder. The agent reads
              what is in the files you add, including any instructions written in them by whoever made the file, so add only files
              you would let it act on. If the agent repeats something from a file in what it says, that is uploaded like anything
              else it says.
            </li>
            <li>
              <span className={strong}>Your replies.</span> The text you send, with your phone&apos;s signature, until your PC collects it.
            </li>
            <li>
              <span className={strong}>Requests to start a session.</span> When you press Sign and start: your words, the signature, which
              PC and which folder (as a random number), and when. Once you have confirmed that computer&apos;s code on a device, the
              words that device sends are sealed to the computer and this site cannot read them. Until then they are not sealed, so
              this site can read them until your PC collects and answers them. Either way they are then removed, and a record that a start was asked for, and how it ended, stays.
            </li>
            <li>
              <span className={strong}>Requests to end a session or show a computer&apos;s code.</span> When you press End session, or a
              device asks a PC to show its code: the signature, which device, which PC, which session (for ending) and when. The signed
              request is removed once your PC has answered; a record of what was asked and how it ended is removed after a day. The site
              also keeps, for each session, whether it can be ended from a device.
            </li>
            <li>
              <span className={strong}>Folder names, sealed.</span> If you offer folders on a PC for starting sessions, the PC sends their
              names locked for your trusted devices. This site cannot read them. Only you, at that PC, can add or remove a folder.
            </li>
            <li>
              <span className={strong}>Rules, decisions and parked ideas</span> that you or your tools write here.
            </li>
            <li>
              <span className={strong}>A notification address,</span> if you turn notifications on: the address your browser gives this
              site so it can tell that device a session is waiting.
            </li>
            <li>
              <span className={strong}>Your lock,</span> if you turn on fingerprint or face unlock for a device: the public half of the
              passkey that device made, the statement the device signed about it, how long it may sit unused, and when it was last unlocked
              and used. Your fingerprint and face stay on the device and never reach this site.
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
            <li>
              Your source files and the session&apos;s transcript file are not uploaded as files. The one exception is files a session
              made: a picture or PDF it made or changed leaves your PC, sealed, only when one of your trusted devices has that conversation on
              screen. Parts of what is in your files can also appear
              in the text described above.
            </li>
            <li>
              Your phone&apos;s private keys, for signing and for reading. They are made in the browser on that device, they cannot be
              copied out, and this site only ever receives the public halves.
            </li>
            <li>
              Your PC&apos;s private keys, for signing what it sends and for opening what you send to it. They are kept in a file on
              that PC.
            </li>
            <li>
              Your PC&apos;s own list of the phones it trusts. It is not uploaded. Each conversation page does show which devices it was
              locked for.
            </li>
          </List>
        </Section>

        <Section id="lock" title="Fingerprint or face unlock">
          <p>
            You can lock a device with fingerprint or face unlock with a timeout, like a banking app (Windows Hello on a Windows computer).
            It stops someone who picks up your unlocked phone later, or opens the page later. It does not stop a tampered copy of this app
            from acting while you have it unlocked. The timeout when unused is kept by this site and the page; your PC checks that there was
            an unlock within 12 hours.
          </p>
        </Section>

        <Section id="who" title="Who can read it">
          <p>
            The text listed above is stored so that it can be shown to you. Apart from the sealed items (conversation pages, file
            lists, files, added files and sealed start words), it is not hidden
            from the site itself: whoever runs this copy of {BRAND.name}, and AWS as its host, could read it. That includes session
            titles, project folder names, browser tab titles, what a waiting session said or asked, your reply until your PC collects
            it, the words of a new session until your PC answers, and your rules, decisions and parked ideas. The sealed items stay locked to them as long as the app this site
            sends to your device has not been tampered with. Your PC signs its conversation pages and file lists, and a device checks
            that signature only after you have confirmed the computer&apos;s code on it: before that, a tampered site could show a
            made-up page or list in place of the real one. The contents of a picture or PDF you open are sealed but not signed, so
            a tampered site could show a made-up preview even then. Confirming the code shows that your device holds that
            computer&apos;s keys. It does not protect you if the app itself has been tampered with. Other people who use this site cannot read any of it: every row belongs to one account,
            and every request is checked against the account that made it.
          </p>
          <p>
            What the site cannot do is act on your PC. It cannot run a command there, and it cannot make up an answer or start a session:
            your PC only accepts a reply or a start that carries the signature of a device you approved on that PC. A device you approved
            can start a session, only in a folder you offered at that PC.
          </p>
          <p>
            Nothing is sold or shared, and there is no advertising or visitor tracking. Two outside services are involved: AWS, which hosts
            the site, its database and its sign-in; and, only if you turn notifications on, the notification service of your browser
            (Google, Apple or Mozilla), which delivers an encrypted notice to your device.
          </p>
        </Section>

        <Section id="kept" title="How long it is kept">
          <List>
            <li>
              A request to start a session: the words are removed when your PC answers. If it never does, the request stops being
              handed out after five minutes and the words are removed at the site&apos;s next clean-up. The record
              without them is deleted after a day, at the site&apos;s next clean-up.
            </li>
            <li>The sealed list of folder names: replaced when you change it, and removed when you offer no folders.</li>
            <li>What a waiting session said: until one day after the session stops waiting, then it is deleted.</li>
            <li>
              The text of a reply: removed as soon as your PC collects it, or when it expires uncollected. A record that a reply was sent,
              without its text, stays.
            </li>
            <li>
              Sealed conversation pages: at most 4 for each session, for about an hour. After an hour they are no longer handed out, and
              the site&apos;s next clean-up deletes them. They are also cleared when your PC no longer lists the session.
            </li>
            <li>
              Sealed file lists and files: for about an hour, then no longer handed out, and deleted at the site&apos;s next clean-up.
              They are also cleared when your PC no longer lists the session. One account can have at most 100 MB of files waiting.
            </li>
            <li>
              Files you add: the sealed pieces are deleted as soon as your PC has dealt with them, and after an hour regardless.
              The record of the send, without names or contents, is deleted after an hour, at the site&apos;s next clean-up. They
              count towards the same 100 MB of files waiting. The files your PC wrote stay on your PC until you delete them.
            </li>
            <li>Your PC&apos;s public keys: until you remove that PC.</li>
            <li>Sessions: replaced each time your PC reports. A session your PC no longer lists is removed.</li>
            <li>
              Browser chat tabs: a tab is removed when it is closed or you switch its site off; all of a browser&apos;s tabs are removed
              two hours after that browser was last heard from.
            </li>
            <li>A pairing code: an hour after it expires.</li>
            <li>Devices, rules, decisions and parked ideas: until you remove them.</li>
            <li>A lock&apos;s record: until you remove the device. A one-time unlock code: five minutes, then deleted at the next clean-up.</li>
          </List>
        </Section>

        <Section id="browser" title="What is kept in your browser">
          <p>
            A sign-in cookie; if the lock is on, a second cookie that names this browser to it and a note of which passkey to ask for;
            your phone&apos;s signing and reading keys; for each computer whose code you answered about, its public
            keys and your answer; a few settings, such as light or dark and a reply you were still typing; and, until you close the tab or sign out, the
            last list of sessions that tab showed, so it can appear at once when you reload. If a page was slow to open, its timings
            (numbers and script file names) are kept too, until you press Clear under Settings.
            Clearing this site&apos;s data in the browser removes them all, including those keys, so that device would need to be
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
            The optional {BRAND.name} extension reads the list of your sessions that are waiting, from this site, using the sign-in your browser
            already has. Between reads it checks the change counter described above. In your browser&apos;s extension storage it keeps this
            site&apos;s address, the last list (each session&apos;s title, project, PC name, kind of wait and how long it has waited), which ones it has
            already notified you about, and the counter&apos;s key and number. It does not keep or show what a session asked, it cannot
            answer for you, and it does not read or change any other website, except the chat sites you switch on. On those it reads
            only whether a reply is being written and the tab&apos;s title, and sends that here. &quot;Remove access&quot; in its settings
            deletes all of that.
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
