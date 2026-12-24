'use client';

import { stashShared } from '@/lib/shared-text';
import { useSyncExternalStore } from 'react';
import { backend, HOSTED } from '@/lib/backend';
import { forgetLastQueue } from '@/lib/last-queue';

/**
 * Where "Sign in" sends people; the page to come back to is appended, URL-encoded.
 *
 * Hosted: this app's own sign-in page (src/app/sign-in), which signs in with the platform.
 * Development: the API dev server's sign-in route (proxied same-origin by next.config.ts) signs in
 * the seeded `demo` user and redirects back.
 */
export const SIGN_IN_URL = HOSTED ? '/sign-in?next=' : '/dev/sign-in?user=demo&next=';

/** The sign-in link for coming back to `returnTo` (default: the current page). */
export function signInHref(returnTo?: string): string {
  const back = returnTo ?? (typeof window !== 'undefined' ? window.location.href : '/app');
  // Text shared into the app stays on this device: it is not sent along as part of the way back.
  return `${SIGN_IN_URL}${encodeURIComponent(typeof window !== 'undefined' ? stashShared(back) : back)}`;
}

/**
 * Ends the sign-in on this device, then loads the public page. Typed drafts stay on the device.
 * Notifications to this device stop first, so session titles do not keep appearing on it.
 */
export async function signOut(): Promise<void> {
  forgetLastQueue({ signingOut: true });
  // Loaded only now: api.ts depends on this module through http.ts.
  await import('./api').then((m) => m.forgetNotificationsHere()).catch(() => undefined);
  const client = backend();
  if (client) {
    // If the platform cannot be reached the local session is still dropped.
    await client.auth.signOut().catch(() => undefined);
    window.location.assign('/');
  } else {
    window.location.assign('/dev/sign-out');
  }
}

export interface AuthState {
  /** The API answered 401: nobody is signed in (or the sign-in ended). */
  signedOut: boolean;
  /** A step needs a recent sign-in (403 fresh_sign_in_required). */
  freshNeeded: boolean;
}

const INITIAL: AuthState = { signedOut: false, freshNeeded: false };
let state: AuthState = INITIAL;
const listeners = new Set<() => void>();

function set(next: Partial<AuthState>) {
  const merged = { ...state, ...next };
  if (merged.signedOut === state.signedOut && merged.freshNeeded === state.freshNeeded) return;
  state = merged;
  listeners.forEach((l) => l());
}

export const markSignedOut = () => {
  forgetLastQueue();
  set({ signedOut: true });
};
export const markSignedIn = () => set({ signedOut: false });
export const markFreshNeeded = () => set({ freshNeeded: true });
export const dismissFreshNeeded = () => set({ freshNeeded: false });

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Sign-in state as the API last reported it. Starts as "signed in" until a request says otherwise. */
export function useAuthState(): AuthState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => INITIAL,
  );
}
