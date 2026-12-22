'use client';

import { useId, useMemo, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { formatCount } from '@/lib/time';
import { CopyButton } from './CopyButton';
import { Icon } from './icons';

type Block = { kind: 'text'; text: string } | { kind: 'code'; lang: string; text: string };

/** Splits agent output into prose and fenced code blocks. An unclosed fence runs to the end. */
export function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.split('\n');
  let buf: string[] = [];
  let inCode = false;
  let lang = '';
  const flush = () => {
    const joined = buf.join('\n');
    if (inCode) blocks.push({ kind: 'code', lang, text: joined.replace(/\n+$/, '') });
    else if (joined.trim()) blocks.push({ kind: 'text', text: joined.trim() });
    buf = [];
  };
  for (const line of lines) {
    const fence = line.match(/^\s*```\s*([\w+-]*)\s*$/);
    if (fence) {
      flush();
      if (!inCode) lang = fence[1] ?? '';
      inCode = !inCode;
      continue;
    }
    buf.push(line);
  }
  flush();
  return blocks;
}

/** Inline code, **bold**, and the scrubber's "[removed: ...]" markers. Nothing here becomes a link or HTML. */
function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(`[^`\n]+`|\[removed: [^\]\n]+\]|\*\*[^*\n]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={i} className="rounded-md bg-surface-2 px-1 py-0.5 font-mono text-[0.875em] ring-1 ring-line ring-inset">
          {part.slice(1, -1)}
        </code>
      );
    }
    const redacted = part.match(/^\[removed: ([^\]]+)\]$/);
    if (redacted) return <Redaction key={i} reason={redacted[1] ?? 'secret'} />;
    return part;
  });
}

/** How a hidden secret looks inline: the reason, never the value. */
export function Redaction({ reason }: { reason: string }) {
  return (
    <span className="mx-0.5 inline-flex items-center gap-1 rounded-md bg-amber-soft px-1.5 py-0.5 align-baseline font-sans text-[0.8125rem] font-medium text-amber-strong ring-1 ring-amber-line/40 ring-inset">
      <Icon name="eyeOff" size={14} />
      <span>hidden: {reason}</span>
    </span>
  );
}

export interface CodeBlockProps {
  text: string;
  /** Shown above the block, e.g. "Bash" or the language. */
  label?: string;
  /** Wrap long lines instead of scrolling sideways. Use for anything someone must approve. */
  wrap?: boolean;
  copy?: boolean;
  className?: string;
  /** Cap the height; the block scrolls inside itself beyond this. */
  maxHeightClass?: string;
}

export function CodeBlock({ text, label, wrap, copy, className, maxHeightClass }: CodeBlockProps) {
  return (
    <figure className={cn('min-w-0 overflow-hidden rounded-xl border border-line bg-surface-2', className)}>
      {label || copy ? (
        <figcaption className="flex items-center justify-between gap-2 border-b border-line pr-0.5 pl-3 text-xs font-semibold tracking-wide text-ink-2 uppercase">
          <span className="py-2">{label}</span>
          {copy ? <CopyButton text={text} what={label ? label.toLowerCase() : 'code'} /> : null}
        </figcaption>
      ) : null}
      <pre
        tabIndex={0}
        aria-label={label ? `${label}, code` : 'Code'}
        className={cn(
          'p-3 font-mono text-[0.8125rem] leading-relaxed text-ink',
          wrap ? 'wrap-anywhere whitespace-pre-wrap' : 'overflow-x-auto whitespace-pre',
          maxHeightClass && cn('overflow-y-auto', maxHeightClass),
        )}
      >
        <code>{text}</code>
      </pre>
    </figure>
  );
}

export interface AgentTextProps {
  text: string;
  /** Characters shown before "Show all". 600 per story N2. */
  collapseAt?: number;
  className?: string;
  /** Text appended by the PC when it cut the message at the upload cap. */
  truncatedAtSource?: boolean;
}

/** Prose, line by line: "# heading" lines become bold lines, everything else is kept as written. */
function renderProse(text: string): ReactNode[] {
  return text.split('\n').map((line, i, all) => {
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    const end = i < all.length - 1 ? '\n' : '';
    return (
      <span key={i} className={heading ? 'font-semibold' : undefined}>
        {renderInline(heading ? (heading[1] ?? '') : line)}
        {end}
      </span>
    );
  });
}

/**
 * The agent's own words, in the reading font so a phone fits more of them on a line; code stays
 * in monospace. Wraps everywhere, so nothing pushes the page sideways; code blocks scroll inside
 * themselves. Long output collapses with "Show all".
 */
export function AgentText({ text, collapseAt = 600, className, truncatedAtSource }: AgentTextProps) {
  const [expanded, setExpanded] = useState(false);
  const regionId = useId();
  const long = text.length > collapseAt + 80;

  const shown = useMemo(() => {
    if (!long || expanded) return text;
    let cut = text.lastIndexOf('\n', collapseAt);
    if (cut < collapseAt * 0.6) cut = text.lastIndexOf(' ', collapseAt);
    if (cut < collapseAt * 0.6) cut = collapseAt;
    return text.slice(0, cut).trimEnd();
  }, [text, long, expanded, collapseAt]);

  const blocks = useMemo(() => parseBlocks(shown), [shown]);
  const hiddenChars = text.length - shown.length;

  return (
    <div className={cn('min-w-0', className)}>
      <div
        id={regionId}
        className={cn(
          'relative flex min-w-0 flex-col gap-3 text-[0.9375rem] leading-[1.55] text-ink',
          long && !expanded && 'after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-10 after:bg-linear-to-t after:from-surface after:to-transparent after:content-[""]',
        )}
      >
        {blocks.map((b, i) =>
          b.kind === 'code' ? (
            <CodeBlock key={i} text={b.text} label={b.lang || undefined} />
          ) : (
            <p key={i} className="wrap-anywhere whitespace-pre-wrap">
              {renderProse(b.text)}
            </p>
          ),
        )}
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={regionId}
          onClick={() => setExpanded((v) => !v)}
          className="mt-2 inline-flex h-11 items-center gap-1.5 rounded-xl px-2 -ml-2 text-sm font-semibold text-accent hover:bg-accent-soft"
        >
          <Icon name="chevronDown" size={18} className={cn('transition-transform', expanded && 'rotate-180')} />
          {expanded ? 'Show less' : `Show all (${formatCount(hiddenChars)} more characters)`}
        </button>
      ) : null}
      {truncatedAtSource && (expanded || !long) ? (
        <p className="mt-2 text-xs text-ink-2">The PC shortened this message to 4,000 characters before sending it.</p>
      ) : null}
    </div>
  );
}
