/**
 * The hosting platform's sign-in client, for browser code only (call it from an event handler or
 * an effect, never while a page renders on the server).
 *
 * The two values are public by design: the backend's address and its publishable key, which every
 * visitor's browser needs. next.config.ts inlines them at build time. In local development there
 * is no hosted backend, both are empty, and the app uses the API dev server's sign-in instead.
 *
 * `sessionStore: 'cookie'` keeps the session in a cookie on this app's own host, which is what
 * lets the API (same host, server code) see who is signed in.
 */
import { createClient } from '@aws-amplifygen3/backend-client-js';

const BACKEND_URL = process.env.AMPLIFY_BACKEND_URL ?? '';
const PUBLISHABLE_KEY = process.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY ?? '';

/** True when this build talks to a hosted backend (false in local development). */
export const HOSTED = BACKEND_URL !== '' && PUBLISHABLE_KEY !== '';

type Backend = ReturnType<typeof createClient>;
let client: Backend | undefined;

/** The one client for this page, or null when there is no hosted backend. */
export function backend(): Backend | null {
  if (!HOSTED) return null;
  client ??= createClient(BACKEND_URL, PUBLISHABLE_KEY, { auth: { sessionStore: 'cookie' } });
  return client;
}
