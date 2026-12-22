/**
 * Installing the web app on this phone. Chrome offers a one-tap install by firing
 * `beforeinstallprompt` once, early; the event is kept here so the Settings page can use it
 * whenever it opens. "Installed" is only ever claimed when the page is running as an app
 * (display-mode standalone), never from a guess.
 */
import { isStandalone } from './push-client';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPromptEvent | null = null;
let started = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

/** Starts listening (once per page load). Safe to call from anywhere on the client. */
export function watchInstallPrompt(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    tell();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    tell();
  });
}

export type InstallState = 'running_as_app' | 'can_prompt' | 'instructions';

export function installState(): InstallState {
  if (isStandalone()) return 'running_as_app';
  return deferred ? 'can_prompt' : 'instructions';
}

export function subscribeInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows the browser's own install question. Resolves true if the person accepted. */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  deferred = null;
  tell();
  await e.prompt();
  const { outcome } = await e.userChoice;
  return outcome === 'accepted';
}
