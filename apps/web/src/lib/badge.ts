/**
 * The count on the installed app's icon (needs you + failed + new). Only some browsers have it
 * (Chrome and Edge installed apps, Safari for Home Screen apps); everywhere else this does
 * nothing, and it never throws. The service worker sets the same badge from a push, so the count
 * is right while the app is closed; this keeps it right while the app is open, and clears it.
 */
interface BadgeNavigator {
  setAppBadge?: (n?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

export function setBadge(count: number, nav: BadgeNavigator | undefined = typeof navigator === 'undefined' ? undefined : navigator): void {
  if (!nav) return;
  try {
    const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    const done = n > 0 ? nav.setAppBadge?.(n) : nav.clearAppBadge?.();
    // A rejected promise (no permission, not installed) is not worth a message.
    void Promise.resolve(done).catch(() => undefined);
  } catch {
    // A browser that lacks it, or throws synchronously: nothing to do.
  }
}

export function clearBadge(nav?: BadgeNavigator): void {
  setBadge(0, nav ?? (typeof navigator === 'undefined' ? undefined : navigator));
}
