'use client';

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { lockNow, prepareUnlock, reportUse, resetLock, unlock, type Ready } from '@/data/lock';
import { signInHref } from '@/data/session';
import { BRAND } from '@/lib/brand';
import { forgetLastQueue } from '@/lib/last-queue';
import { lockExpired, lockSnapshot, noteUse, serverLockSnapshot, subscribeLock } from '@/lib/lock-state';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Logo } from './Logo';

/**
 * The fingerprint or face lock. While it is closed nothing of the app is mounted: no session,
 * title or count is fetched, drawn or held in the page behind the lock screen.
 */
export function LockGate({ children }: { children: ReactNode }) {
  const { status } = useSyncExternalStore(subscribeLock, lockSnapshot, serverLockSnapshot);
  if (status === 'locked') return <LockScreen />;
  return (
    <>
      {status === 'unlocked' ? <LockWatch /> : null}
      {children}
    </>
  );
}

/**
 * What counts as using the app: a touch, a key, or a scroll by the person. Scroll events are not
 * listened to, because the page scrolls itself when new text arrives.
 */
const USE_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'touchmove'] as const;
const REPORT_EVERY_MS = 60_000;

function LockWatch() {
  useEffect(() => {
    let reported = Date.now();
    const check = (): boolean => {
      if (!lockExpired(Date.now())) return false;
      lockNow();
      return true;
    };
    const used = () => {
      // A tap after the time ran out locks; it does not revive.
      if (check()) return;
      const now = Date.now();
      noteUse(now);
      if (now - reported >= REPORT_EVERY_MS) {
        reported = now;
        reportUse();
      }
    };
    const options = { capture: true, passive: true } as const;
    USE_EVENTS.forEach((e) => window.addEventListener(e, used, options));
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    const timer = window.setInterval(check, 2000);
    return () => {
      USE_EVENTS.forEach((e) => window.removeEventListener(e, used, options));
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.clearInterval(timer);
    };
  }, []);
  return null;
}

function LockScreen() {
  const [ready, setReady] = useState<Ready | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [lost, setLost] = useState(false);
  const [signInNeeded, setSignInNeeded] = useState(false);

  useEffect(() => {
    // The list kept for a quick reload has session titles in it.
    forgetLastQueue();
    document.title = BRAND.name;
    let live = true;
    // Asked for ahead of the tap, so the prompt follows it at once.
    prepareUnlock()
      .then((r) => live && setReady(r))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const open = () => {
    setBusy(true);
    setProblem(null);
    const prepared = ready;
    setReady(null);
    unlock(prepared)
      .catch((e: unknown) => setProblem(e instanceof Error ? e.message : 'That did not work. Try again.'))
      .finally(() => setBusy(false));
  };

  const remove = () => {
    setBusy(true);
    setProblem(null);
    resetLock()
      .catch((e: unknown) => {
        if ((e as { errorCode?: string }).errorCode === 'fresh_sign_in_required') setSignInNeeded(true);
        else setProblem(e instanceof Error ? e.message : 'That did not work. Try again.');
      })
      .finally(() => setBusy(false));
  };

  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-6 px-gutter py-10 text-center">
      <Logo />
      <h1 className="sr-only">{BRAND.name} is locked</h1>
      <Button size="lg" variant="primary" icon="key" loading={busy} loadingLabel="Waiting" onClick={open}>
        Unlock
      </Button>
      {problem ? (
        <p role="alert" className="max-w-sm text-sm text-ink">
          {problem}
        </p>
      ) : null}
      {problem && !lost ? (
        <button type="button" className="text-sm text-ink-2 underline underline-offset-4 hover:text-ink" onClick={() => setLost(true)}>
          It no longer works on this device
        </button>
      ) : null}
      {lost ? (
        <div className="flex max-w-sm flex-col items-center gap-3">
          <p className="text-sm text-ink-2">
            You can remove this device from your account, with its lock, and pair it again at your computer like a new one. That needs a sign-in
            from the last few minutes.
          </p>
          {signInNeeded ? (
            // A full page load: sign-in is served outside this app.
            <a href={signInHref('/app')} className={buttonClasses('secondary', 'md')}>
              Sign in again
            </a>
          ) : (
            <Button variant="danger-soft" disabled={busy} onClick={remove}>
              Remove this device
            </Button>
          )}
        </div>
      ) : null}
    </main>
  );
}
