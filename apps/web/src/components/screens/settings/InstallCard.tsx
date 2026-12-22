'use client';

import { useEffect, useState } from 'react';
import { BRAND } from '@/lib/brand';
import { installState, promptInstall, subscribeInstall, watchInstallPrompt, type InstallState } from '@/lib/install';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, SectionHeading } from '@/components/ui/Card';
import { Icon } from '@/components/ui/icons';

/**
 * Install on this phone. One tap when Chrome offers it; otherwise the two steps by hand. It says
 * "running as an app" only when this page really is running as one (no browser address bar).
 */
export function InstallCard() {
  // Starts on the instructions so server and browser render the same; the real state is read after mounting.
  const [state, setState] = useState<InstallState>('instructions');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    watchInstallPrompt();
    const sync = () => setState(installState());
    sync();
    return subscribeInstall(sync);
  }, []);

  return (
    <section aria-labelledby="install-h" className="mt-8">
      <SectionHeading id="install-h">Install on this phone</SectionHeading>
      <Card className="flex flex-col gap-3">
        {state === 'running_as_app' ? (
          <p className="flex items-center gap-2 text-sm text-ink">
            <Badge tone="green" icon="check">Running as an app</Badge>
            {BRAND.name} is open as an app on this phone.
          </p>
        ) : state === 'can_prompt' ? (
          <>
            <p className="text-sm text-ink-2">Opens full screen from your Home Screen, with no address bar.</p>
            <Button
              variant="primary"
              icon="phone"
              loading={busy}
              className="self-start"
              onClick={() => {
                setBusy(true);
                void promptInstall().finally(() => setBusy(false));
              }}
            >
              Install on this phone
            </Button>
          </>
        ) : (
          <div className="text-sm text-ink-2">
            <p className="flex items-center gap-2 text-ink">
              <Icon name="phone" size={18} className="text-ink-2" />
              Opens full screen from your Home Screen, with no address bar.
            </p>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              <li>Open the browser menu (the three dots in Chrome).</li>
              <li>Tap Install app, or Add to Home screen.</li>
            </ol>
          </div>
        )}
      </Card>
    </section>
  );
}
