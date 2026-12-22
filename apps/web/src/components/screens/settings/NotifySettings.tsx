'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { NotifyPrefs } from '@/data/types';
import { modeOf, withMode, withQuiet, withQuietTime, type SessionMode } from '@/lib/notify-prefs';
import type { PrefsStatus } from '@/lib/use-notify-prefs';
import { Banner } from '@/components/ui/Banner';
import { Card, SectionHeading } from '@/components/ui/Card';
import { SessionNotifyChoice } from '@/components/ui/SessionNotifyChoice';
import { SettingRow } from '@/components/ui/SettingRow';

export interface NotifySettingsProps {
  status: PrefsStatus;
  prefs: NotifyPrefs;
  savedAt: number | null;
  onChange: (update: (p: NotifyPrefs) => NotifyPrefs) => void;
  /** Session titles from the queue, by id. A listed session that is not here has ended. */
  titles: ReadonlyMap<string, string>;
  /** The server has no push keys: choices are still saved, but nothing is pushed yet. */
  pushUnavailable: boolean;
}

const timeInput =
  'h-12 rounded-xl border border-line-strong/70 bg-surface px-3 text-base text-ink focus:border-accent focus:ring-3 focus:ring-accent/25 focus:outline-none';

/**
 * What gets pushed to this phone, and when. Saved on every change. Works whether or not push is
 * set up on the server; the push on/off control for this browser sits below it.
 */
export function NotifySettings({ status, prefs, savedAt, onChange, titles, pushUnavailable }: NotifySettingsProps) {
  const [showSaved, setShowSaved] = useState(false);
  useEffect(() => {
    if (savedAt === null) return;
    setShowSaved(true);
    const t = setTimeout(() => setShowSaved(false), 2500);
    return () => clearTimeout(t);
  }, [savedAt]);

  return (
    <section aria-labelledby="notify-settings-h">
      <SectionHeading
        id="notify-settings-h"
        action={
          <span role="status" aria-live="polite" className="text-sm font-medium text-green-strong">
            {showSaved ? 'Saved' : ''}
          </span>
        }
      >
        Notifications
      </SectionHeading>

      {status === 'loading' ? (
        <p className="text-sm text-ink-2">Loading your notification choices.</p>
      ) : status === 'error' ? (
        <Banner tone="warn" title="Could not load your notification choices">
          Reload the page to try again.
        </Banner>
      ) : status === 'unpaired' ? (
        <Card className="text-sm text-ink-2">
          This browser is not a paired phone, so it has no notification choices to set.{' '}
          <Link href="/app/devices" className="font-medium text-accent underline underline-offset-2">
            Pair it on the Devices page
          </Link>
          .
        </Card>
      ) : (
        <div className="flex flex-col gap-3">
          {pushUnavailable ? (
            <Banner tone="info" title="Pushes start once this server has its push keys">
              Your choices below are saved now and apply from then on.
            </Banner>
          ) : null}
          <Card padded={false} className="flex flex-col gap-1 px-4 py-2">
            <SettingRow
              label="Needs you and Failed"
              hint="Pushed when you are away from the PC, or after 10 minutes unanswered."
              checked={prefs.level1}
              onChange={(on) => onChange((p) => ({ ...p, level1: on }))}
            />
            <SettingRow
              label="New results"
              hint="Pushed only if the turn ran over 10 minutes and you are away; otherwise just counts."
              checked={prefs.level2}
              onChange={(on) => onChange((p) => ({ ...p, level2: on }))}
              divided
            />
            <SettingRow
              label="Also notify this phone while I'm at my PC"
              hint="Needs you and Failed arrive on this phone at once, even while you are working at the PC."
              checked={prefs.atDesk}
              onChange={(on) => onChange((p) => ({ ...p, atDesk: on }))}
              divided
            />
            <SettingRow
              label="Show the question in notifications"
              hint="The notification carries the first words of the question. Off: it says only that there is something to read."
              checked={prefs.showQuestion}
              onChange={(on) => onChange((p) => ({ ...p, showQuestion: on }))}
              divided
            />
            <SettingRow
              label="Quiet hours"
              hint="Holds pushes until these times end."
              checked={prefs.quiet !== null}
              onChange={(on) => onChange((p) => withQuiet(p, on))}
              divided
            />
            {prefs.quiet ? (
              <div className="flex flex-wrap items-end gap-3 pb-2">
                <label className="flex flex-col gap-1 text-sm font-medium text-ink">
                  Quiet hours from
                  <input
                    type="time"
                    className={timeInput}
                    value={prefs.quiet.start}
                    onChange={(e) => onChange((p) => withQuietTime(p, 'start', e.target.value))}
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium text-ink">
                  Quiet hours to
                  <input
                    type="time"
                    className={timeInput}
                    value={prefs.quiet.end}
                    onChange={(e) => onChange((p) => withQuietTime(p, 'end', e.target.value))}
                  />
                </label>
                <p className="text-sm text-ink-2">
                  Time zone: <span className="font-medium text-ink">{prefs.quiet.tz}</span>
                </p>
              </div>
            ) : null}
          </Card>

          {prefs.watch.length + prefs.muted.length > 0 ? (
            <SessionChoices
              ids={[...prefs.watch, ...prefs.muted]}
              prefs={prefs}
              titles={titles}
              onMode={(id, mode) => onChange((p) => withMode(p, id, mode))}
            />
          ) : null}
        </div>
      )}
    </section>
  );
}

/** Sessions with their own choice (Watch or Quiet), each with the same three-way control as the session page. */
function SessionChoices({
  ids,
  prefs,
  titles,
  onMode,
}: {
  ids: string[];
  prefs: NotifyPrefs;
  titles: ReadonlyMap<string, string>;
  onMode: (id: string, mode: SessionMode) => void;
}) {
  return (
    <Card padded={false} className="flex flex-col gap-1 px-4 py-3" aria-label="Sessions with their own notification setting">
      <h3 className="text-sm font-semibold text-ink">Sessions with their own notification setting</h3>
      <p className="text-sm text-ink-2">
        Watch interrupts you the next time that session finishes or asks. Quiet keeps it in the Queue and sends nothing to this phone.
      </p>
      <ul>
          {ids.map((id) => {
            const name = titles.get(id) ?? 'A session that ended';
            return (
              <li key={id} className="flex flex-col gap-2 border-t border-line py-3 first:border-t-0">
                <span className="min-w-0 truncate text-sm font-medium text-ink">{name}</span>
                <SessionNotifyChoice mode={modeOf(prefs, id)} onChange={(m) => onMode(id, m)} label={`Notifications for ${name}`} hideLabel size="sm" />
              </li>
            );
          })}
      </ul>
    </Card>
  );
}
