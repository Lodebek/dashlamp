'use client';

import { useSearchParams } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { backend, HOSTED } from '@/lib/backend';
import { BRAND } from '@/lib/brand';
import { forgetLastQueue } from '@/lib/last-queue';

/** Matches backend.auth.emailAndPassword.minPasswordLength in amplify.jsonc. */
const MIN_PASSWORD = 12;

type Mode = 'sign-in' | 'create';

/**
 * Where to go after signing in. Only a path on this site is accepted: anything else (another
 * site, a `//host` link, a `javascript:` link) falls back to the app, so a crafted sign-in link
 * cannot send a person somewhere else with a fresh session.
 */
function safeReturn(next: string | null): string {
  if (!next) return '/app';
  try {
    const url = new URL(next, window.location.origin);
    if (url.origin !== window.location.origin) return '/app';
    if (url.pathname.startsWith('/sign-in')) return '/app';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/app';
  }
}

/** The platform's error codes, in words a person can act on. */
function explain(code: string | undefined, status: number | undefined, mode: Mode): string {
  switch (code) {
    case 'INVALID_EMAIL_OR_PASSWORD':
      return 'That email and password do not match an account.';
    case 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL':
      return 'An account with that email already exists. Choose "Sign in" instead.';
    case 'PASSWORD_TOO_SHORT':
      return `The password needs at least ${MIN_PASSWORD} characters.`;
    case 'PASSWORD_TOO_LONG':
      return 'That password is too long. Use 128 characters or fewer.';
    case 'INVALID_EMAIL':
      return 'That does not look like an email address.';
    case 'EMAIL_PASSWORD_SIGN_UP_DISABLED':
      return 'New accounts are closed on this copy. Ask its owner for access.';
    case 'EMAIL_NOT_VERIFIED':
      return 'Check your email for a confirmation link, then sign in.';
    case 'BANNED_USER':
      return 'This account has been turned off.';
    case 'over_request_rate_limit':
      return 'Too many tries. Wait a minute, then try again.';
    default:
      break;
  }
  if (status === 0) return 'Could not reach the sign-in service. Check your connection and try again.';
  if (status === 429) return 'Too many tries. Wait a minute, then try again.';
  return mode === 'create' ? 'The account could not be created. Please try again.' : 'Sign-in did not work. Please try again.';
}

export function SignInForm() {
  const params = useSearchParams();
  // Whoever signs in next must not be shown the list kept for the person before.
  useEffect(() => forgetLastQueue(), []);
  const [mode, setMode] = useState<Mode>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!HOSTED) {
    return (
      <Banner tone="info" title="Sign-in is not set up in this copy">
        This build has no hosted sign-in. In development, use the API dev server&apos;s sign-in link.
      </Banner>
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const address = email.trim();
    if (mode === 'create' && password.length < MIN_PASSWORD) {
      setError(`The password needs at least ${MIN_PASSWORD} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const client = backend();
      if (!client) throw new Error('no client');
      const { data, error: failure } =
        mode === 'create'
          ? await client.auth.signUp.email({ email: address, password, name: address.split('@')[0] || address })
          : await client.auth.signIn.email({ email: address, password });
      if (failure) {
        setError(explain(failure.code, failure.status, mode));
        setBusy(false);
        return;
      }
      if (!data?.session) {
        // An account that must confirm its email first has no session yet.
        setError('Check your email for a confirmation link, then sign in.');
        setMode('sign-in');
        setBusy(false);
        return;
      }
      // A full page load, so every screen starts from the new sign-in.
      window.location.assign(safeReturn(params.get('next')));
    } catch {
      setError(explain(undefined, 0, mode));
      setBusy(false);
    }
  }

  const creating = mode === 'create';
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2 text-center">
        <h1 className="text-xl font-semibold tracking-tight text-ink">{creating ? 'Create your account' : `Sign in to ${BRAND.name}`}</h1>
        <p className="text-ink-2">
          {creating
            ? 'Your account holds the list of your PCs and phones. Replies are signed on your phone, not here.'
            : 'See what your AI sessions are waiting on, and answer them from this device.'}
        </p>
      </div>

      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error ? (
          <Banner tone="error" icon="alert" live title={error} />
        ) : null}
        <Input
          label="Email"
          type="email"
          name="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
        />
        <Input
          label="Password"
          type="password"
          name="password"
          autoComplete={creating ? 'new-password' : 'current-password'}
          required
          minLength={creating ? MIN_PASSWORD : undefined}
          hint={creating ? `At least ${MIN_PASSWORD} characters. A password manager is the easy way.` : undefined}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
        />
        <Button
          type="submit"
          variant="primary"
          size="lg"
          fullWidth
          loading={busy}
          loadingLabel={creating ? 'Creating account' : 'Signing in'}
          disabled={!email.trim() || !password}
        >
          {creating ? 'Create account' : 'Sign in'}
        </Button>
      </form>

      <p className="text-center text-sm text-ink-2">
        {creating ? 'Already have an account?' : 'New here?'}{' '}
        <button
          type="button"
          className="font-medium text-ink underline underline-offset-4"
          onClick={() => {
            setMode(creating ? 'sign-in' : 'create');
            setError(null);
          }}
          disabled={busy}
        >
          {creating ? 'Sign in' : 'Create an account'}
        </button>
      </p>
    </div>
  );
}
