'use client';

import { useState, type ReactNode } from 'react';
import { signOut } from '@/data/session';
import { PageBody, PageHeader } from '@/components/app/Page';
import { ThemeControl } from '@/components/app/ThemeControl';
import { Button } from '@/components/ui/Button';
import { Card, SectionHeading } from '@/components/ui/Card';
import { Icon } from '@/components/ui/icons';
import { Sheet } from '@/components/ui/Sheet';
import { SettingRow } from '@/components/ui/SettingRow';
import { usePreviewPref } from '@/lib/preview-pref';
import { InstallCard } from './InstallCard';
import { LockSettings } from './LockSettings';
import { PushRecordCard } from './PushRecordCard';
import { SlowLoadsCard } from './SlowLoadsCard';

export interface SettingsScreenProps {
  /** What gets pushed and when (the container supplies it). */
  notifySettings?: ReactNode;
  /** Notifications for this device (the container supplies it, since it reads its own data). */
  notifications?: ReactNode;
}

export function SettingsScreen({ notifications, notifySettings }: SettingsScreenProps) {
  const [cloudOpen, setCloudOpen] = useState(false);
  return (
    <>
      <PageHeader title="Settings" subtitle="This device and your account" />
      <PageBody>
        <section aria-labelledby="look-h" className="md:hidden">
          <SectionHeading id="look-h">Appearance</SectionHeading>
          <ThemeControl />
        </section>

        {notifySettings ? <div className="mt-8 md:mt-0">{notifySettings}</div> : null}

        {notifications ? (
          <section aria-label="Push on this device">
            {notifications}
          </section>
        ) : null}

        <LockSettings />

        <FilePreviews />

        <InstallCard />

        {/* Phones have no side rail, so signing out lives here. */}
        <section aria-labelledby="account-h" className="mt-8 md:hidden">
          <SectionHeading id="account-h">Account</SectionHeading>
          <Card className="flex flex-col gap-3">
            <Button variant="danger-soft" fullWidth onClick={() => void signOut()}>
              Sign out
            </Button>
            <p className="text-sm text-ink-2">This device stays paired. Its notifications stop until you sign in again.</p>
          </Card>
        </section>

        <section aria-labelledby="data-h" className="mt-8">
          <SectionHeading id="data-h">Your data</SectionHeading>
          <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-ink">What the cloud stores</p>
              <p className="text-sm text-ink-2">Short-lived and minimal.</p>
            </div>
            <Button icon="eye" onClick={() => setCloudOpen(true)}>
              See what is stored
            </Button>
          </Card>
        </section>

        <SlowLoadsCard />

        <PushRecordCard />
      </PageBody>

      <CloudDataSheet open={cloudOpen} onClose={() => setCloudOpen(false)} />
    </>
  );
}

function FilePreviews() {
  const [auto, setAuto] = usePreviewPref();
  return (
    <section aria-labelledby="files-h" className="mt-8">
      <SectionHeading id="files-h">Files</SectionHeading>
      <Card>
        <SettingRow
          label="Preview files automatically"
          hint="On this device: a picture or PDF up to 3 MB is fetched from your computer, sealed, when its conversation is on screen."
          checked={auto}
          onChange={setAuto}
        />
      </Card>
    </section>
  );
}

/**
 * What the cloud keeps. "Delete all my data" is not offered: the API has no route for it yet
 * (revoking devices works and takes effect at once).
 */
function CloudDataSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const rows: Array<[string, string]> = [
    ['Your PCs and phones', 'Names, public keys and when each was last seen. Never a private key.'],
    [
      'Sessions while you are away',
      "Project, title and status. While a session waits for you, the agent's last message (up to 4,000 characters, with secrets the PC spots removed first; best effort). Replaced when the wait ends.",
    ],
    [
      'Conversations you open',
      'When you open a session here, your PC sends that conversation sealed so only your own trusted devices can read it. The cloud cannot read it and deletes it after an hour.',
    ],
    ['Your replies', 'Only until your PC collects them: deleted on delivery, or after an hour.'],
    [
      'Notifications',
      'For each device that turned them on: the address its browser gave for them, and the keys that encrypt them to that device. Deleted when you turn them off, sign out there, or revoke the device. A notification says only the session title and what it is waiting for; it passes through your browser maker\'s notification service, encrypted so that only your device can read it.',
    ],
    ['Rules and decisions', 'The text you approved, so every session can be told.'],
  ];
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="What the cloud stores"
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <dl className="flex flex-col gap-4">
        {rows.map(([t, d]) => (
          <div key={t}>
            <dt className="font-semibold text-ink">{t}</dt>
            <dd className="mt-0.5 text-sm text-ink-2">{d}</dd>
          </div>
        ))}
        <div className="rounded-xl bg-surface-2 p-3">
          <dt className="font-semibold text-ink">Never stored</dt>
          <dd className="mt-0.5 text-sm text-ink-2">Your code and files. Conversations only in the sealed form above. What a waiting session last said or asked is sent, whether or not you are at your desk, so that it can be listed and answered here.</dd>
        </div>
      </dl>
      <p className="mt-4 flex items-start gap-2 text-sm text-ink-2">
        <Icon name="info" size={16} className="mt-0.5 shrink-0" />
        <span>
          Deleting everything at once is not available from here yet. Revoking a device on the Devices page cuts it off at once, and removing a PC
          removes its sessions from this list.
        </span>
      </p>
    </Sheet>
  );
}
