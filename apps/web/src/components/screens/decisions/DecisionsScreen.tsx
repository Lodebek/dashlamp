'use client';

import { useEffect, useState } from 'react';
import type { DecisionStatus } from '@/lib/core';
import { CAPS } from '@/lib/core';
import type { DecisionView } from '@/data/types';
import { ADAPTER_LABEL } from '@/lib/brand';
import { formatPreviewLines } from '@/lib/sync-preview';
import { formatAgo } from '@/lib/time';
import { useNow } from '@/lib/use-now';
import type { Tone } from '@/lib/status';
import { PageBody, PageHeader } from '@/components/app/Page';
import { CodeBlock } from '@/components/ui/AgentText';
import { Badge } from '@/components/ui/Badge';
import { Banner } from '@/components/ui/Banner';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { TextArea } from '@/components/ui/Field';
import type { IconName } from '@/components/ui/icons';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Sheet } from '@/components/ui/Sheet';
import { SkeletonCards } from '@/components/ui/Skeleton';

export interface DecisionsScreenProps {
  data: DecisionView[] | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onApprove: (d: DecisionView) => Promise<void>;
  onKill: (d: DecisionView) => Promise<void>;
  onSupersede: (d: DecisionView, summary: string) => Promise<void>;
}

type Tab = 'proposed' | 'active' | 'past';

const STATUS_UI: Record<DecisionStatus, { label: string; tone: Tone; icon: IconName }> = {
  PROPOSED: { label: 'Needs approval', tone: 'amber', icon: 'help' },
  ACTIVE: { label: 'Active', tone: 'green', icon: 'checkCircle' },
  SUPERSEDED: { label: 'Replaced', tone: 'neutral', icon: 'refresh' },
  KILLED: { label: 'Killed', tone: 'red', icon: 'xCircle' },
};

const scopeName = (d: DecisionView) => d.project_slug ?? 'Every project';

export function DecisionsScreen({ data, loading, error, onReload, onApprove, onKill, onSupersede }: DecisionsScreenProps) {
  const list = data ?? [];
  const proposed = list.filter((d) => d.status === 'PROPOSED');
  const active = list.filter((d) => d.status === 'ACTIVE');
  const past = list.filter((d) => d.status === 'SUPERSEDED' || d.status === 'KILLED');
  const [tab, setTab] = useState<Tab>('proposed');
  const [killing, setKilling] = useState<DecisionView | null>(null);
  const [replacing, setReplacing] = useState<DecisionView | null>(null);

  // Open on the first tab that has something in it.
  const [chosen, setChosen] = useState(false);
  useEffect(() => {
    if (!data || chosen) return;
    setChosen(true);
    setTab(proposed.length ? 'proposed' : active.length ? 'active' : 'proposed');
  }, [data, chosen, proposed.length, active.length]);

  const shown = tab === 'proposed' ? proposed : tab === 'active' ? active : past;

  return (
    <>
      <PageHeader title="Decisions" subtitle="What every session should know you decided" />
      <PageBody>
        <p className="mb-4 max-w-prose text-sm text-ink-2">Agents propose. Only you approve. Approved ones go to every session in that project.</p>

        {error && !data ? (
          <Banner tone="error" title="Couldn't load decisions" live action={<Button size="sm" icon="refresh" onClick={onReload}>Try again</Button>}>
            {error}
          </Banner>
        ) : null}
        {loading && !data ? <SkeletonCards count={3} label="Loading decisions" /> : null}

        {data ? (
          <>
            <SegmentedControl<Tab>
              label="Show decisions"
              fullWidth
              value={tab}
              onChange={setTab}
              options={[
                { value: 'proposed', label: `To approve${proposed.length ? ` (${proposed.length})` : ''}` },
                { value: 'active', label: `Active (${active.length})` },
                { value: 'past', label: `Past (${past.length})` },
              ]}
            />
            <div className="mt-4" role="region" aria-live="polite" aria-label={`${tab === 'proposed' ? 'To approve' : tab === 'active' ? 'Active' : 'Past'} decisions`}>
              {shown.length ? (
                <ul className="flex flex-col gap-3">
                  {shown.map((d) => (
                    <DecisionCard
                      key={d.decision_id}
                      d={d}
                      onApprove={() => onApprove(d)}
                      onKill={() => (d.status === 'ACTIVE' ? setKilling(d) : onKill(d))}
                      onReplace={() => setReplacing(d)}
                    />
                  ))}
                </ul>
              ) : tab === 'proposed' ? (
                <EmptyState icon="checkCircle" tone="green" title="Nothing to approve" compact>
                  When a session proposes a decision, it waits here for you.
                </EmptyState>
              ) : tab === 'active' ? (
                <EmptyState icon="decision" title="No active decisions" compact>
                  Approve a proposal and it shows up here.
                </EmptyState>
              ) : (
                <EmptyState icon="clock" title="No history yet" compact>
                  Replaced and killed decisions are kept here.
                </EmptyState>
              )}
            </div>
          </>
        ) : null}
      </PageBody>

      <KillSheet d={killing} onClose={() => setKilling(null)} onKill={onKill} />
      <ReplaceSheet d={replacing} onClose={() => setReplacing(null)} onReplace={onSupersede} />
    </>
  );
}

function DecisionCard({ d, onApprove, onKill, onReplace }: { d: DecisionView; onApprove: () => Promise<void>; onKill: () => void | Promise<void>; onReplace: () => void }) {
  const now = useNow();
  const ui = STATUS_UI[d.status];
  const [busy, setBusy] = useState<'approve' | 'kill' | null>(null);
  const run = async (which: 'approve' | 'kill', fn: () => void | Promise<void>) => {
    setBusy(which);
    try {
      await fn();
    } catch {
      // The container already showed why.
    } finally {
      setBusy(null);
    }
  };
  // The server records only where a proposal came from (an agent via MCP, or you), not which one.
  const p = d.proposed_by;
  const by =
    p.kind === 'person'
      ? 'you'
      : p.label
        ? `${p.label}${p.adapter ? ` (${ADAPTER_LABEL[p.adapter]})` : ' (via MCP)'}`
        : 'an agent, via MCP';

  return (
    <Card as="li" edgeTone={ui.tone} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={ui.tone} icon={ui.icon} solid={d.status === 'PROPOSED'}>
          {ui.label}
        </Badge>
        <Badge tone="neutral" icon={d.project_slug ? 'inbox' : 'sparkle'}>
          {scopeName(d)}
        </Badge>
      </div>
      <p className={d.status === 'ACTIVE' || d.status === 'PROPOSED' ? 'text-[1.0625rem] leading-snug font-medium text-ink' : 'text-ink-2 line-through decoration-1'}>
        {d.summary}
      </p>
      {d.status === 'SUPERSEDED' && d.replaced_by_summary ? (
        <p className="text-sm text-ink">
          <span className="text-ink-2">Replaced by: </span>
          {d.replaced_by_summary}
        </p>
      ) : null}
      <p className="text-sm text-ink-2">
        Proposed by {by}
        {now ? ` · ${formatAgo(d.proposed_at, now)}` : ''}
        {d.decided_at && d.status !== 'PROPOSED' && now
          ? ` · ${d.status === 'ACTIVE' ? 'approved' : d.status === 'KILLED' ? 'killed' : 'replaced'} ${formatAgo(d.decided_at, now)}`
          : ''}
      </p>

      {d.status === 'PROPOSED' ? (
        <>
          <div>
            <p className="mb-1.5 text-xs font-semibold tracking-wide text-ink-2 uppercase">Sessions in {scopeName(d)} will be told</p>
            <p className="rounded-lg bg-surface-2 px-3 py-2 font-mono text-[0.8125rem] wrap-anywhere text-ink">DECISION: &ldquo;{d.summary}&rdquo;</p>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
            <Button variant="danger-soft" icon="x" loading={busy === 'kill'} disabled={!!busy} onClick={() => run('kill', onKill)}>
              Kill
            </Button>
            <Button variant="primary" icon="check" loading={busy === 'approve'} disabled={!!busy} onClick={() => run('approve', onApprove)}>
              Approve
            </Button>
          </div>
        </>
      ) : null}
      {d.status === 'ACTIVE' ? (
        <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
          <Button icon="edit" onClick={onReplace}>
            Replace
          </Button>
          <Button variant="danger-soft" icon="x" onClick={() => void onKill()}>
            Kill
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

function KillSheet({ d, onClose, onKill }: { d: DecisionView | null; onClose: () => void; onKill: (d: DecisionView) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      open={!!d}
      onClose={onClose}
      dismissible={!busy}
      title="Kill this decision?"
      description="Sessions that already heard it are told it is retracted, on their next prompt."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="danger"
            icon="x"
            loading={busy}
            onClick={async () => {
              if (!d) return;
              setBusy(true);
              try {
                await onKill(d);
                onClose();
              } catch {
                // Shown by the container; the sheet stays open.
              } finally {
                setBusy(false);
              }
            }}
          >
            Kill decision
          </Button>
        </>
      }
    >
      {d ? <CodeBlock text={formatPreviewLines([{ kind: 'RETRACTED', text: d.summary }])} wrap label="What sessions will be told" /> : null}
    </Sheet>
  );
}

function ReplaceSheet({ d, onClose, onReplace }: { d: DecisionView | null; onClose: () => void; onReplace: (d: DecisionView, s: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (d) setText(d.summary);
  }, [d]);
  const changed = !!d && text.trim() && text.trim() !== d.summary;
  return (
    <Sheet
      open={!!d}
      onClose={onClose}
      dismissible={!busy}
      title="Replace this decision"
      description="The old one is marked replaced, and sessions are told what changed."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            icon="check"
            loading={busy}
            disabled={!changed || text.length > CAPS.decisionSummary}
            onClick={async () => {
              if (!d) return;
              setBusy(true);
              try {
                await onReplace(d, text.trim());
                onClose();
              } catch {
                // Shown by the container; the text stays here.
              } finally {
                setBusy(false);
              }
            }}
          >
            Replace
          </Button>
        </>
      }
    >
      {d ? (
        <div className="flex flex-col gap-4">
          <TextArea label="New decision" value={text} onValueChange={setText} maxChars={CAPS.decisionSummary} rows={3} autoFocus />
          {changed ? (
            <CodeBlock text={formatPreviewLines([{ kind: 'SUPERSEDED', text: d.summary, replacedBy: text.trim() }])} wrap label="What sessions will be told" />
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}
