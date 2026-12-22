import { ButtonLink } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';

export default function NotFound() {
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-gutter">
      <EmptyState
        icon="help"
        title="There's nothing at this address"
        action={
          <>
            <ButtonLink href="/app" variant="primary">
              Open the app
            </ButtonLink>
            <ButtonLink href="/">Home</ButtonLink>
          </>
        }
      >
        The link may be old, or the session it pointed to has ended.
      </EmptyState>
    </main>
  );
}
