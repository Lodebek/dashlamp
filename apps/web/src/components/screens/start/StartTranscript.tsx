import { Icon } from '@/components/ui/icons';
import { Spinner } from '@/components/ui/Spinner';
import { Button } from '@/components/ui/Button';

/**
 * A session that is just starting, shown as the conversation it is about to be: the person's words
 * as the first "You" message and one small line under it, or why nothing started.
 */
export function StartTranscript({ text, status, problem, onRetry }: { text: string; status?: string; problem?: string | null; onRetry?: () => void }) {
  return (
    <section aria-label="Conversation" className="flex flex-col gap-2">
      <ol className="flex flex-col gap-2">
        <li className="flex flex-col items-end gap-0.5 pl-6">
          <p className="text-xs font-medium text-ink-2">You</p>
          <div className="max-w-full rounded-2xl rounded-tr-md bg-accent-soft px-3 py-2 text-[0.9375rem] leading-[1.5] whitespace-pre-wrap text-ink wrap-anywhere">
            {text}
          </div>
        </li>
      </ol>
      {problem ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="flex items-start gap-2 text-sm font-medium text-ink">
            <Icon name="alert" size={18} className="mt-0.5 shrink-0 text-red-strong" />
            <span>{problem}</span>
          </p>
          {onRetry ? (
            <Button size="sm" icon="refresh" onClick={onRetry}>
              Try again
            </Button>
          ) : null}
        </div>
      ) : status ? (
        <p role="status" className="flex items-center gap-2 text-sm text-ink-2">
          <Spinner size={14} />
          <span>{status}</span>
        </p>
      ) : null}
    </section>
  );
}
