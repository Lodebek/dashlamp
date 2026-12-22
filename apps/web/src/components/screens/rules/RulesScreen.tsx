'use client';

import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import type { StandingRule } from '@/lib/core';
import type { RuleInput, RulesView } from '@/data/types';
import { cn } from '@/lib/cn';
import { SYNC_TOKEN_BUDGET, estimateTokens, formatPreviewLines, rulesFor } from '@/lib/sync-preview';
import { PageBody, PageHeader } from '@/components/app/Page';
import { CodeBlock } from '@/components/ui/AgentText';
import { Banner } from '@/components/ui/Banner';
import { Button, IconButton } from '@/components/ui/Button';
import { Card, SectionHeading } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { TextArea } from '@/components/ui/Field';
import { Sheet } from '@/components/ui/Sheet';
import { SkeletonCards } from '@/components/ui/Skeleton';
import { Switch } from '@/components/ui/Switch';

export interface RulesScreenProps {
  data: RulesView | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onSave: (input: RuleInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onToggle: (rule: StandingRule, enabled: boolean) => Promise<void>;
}

const scopeLabel = (p: string | null) => (p === null ? 'Every project' : p);

export function RulesScreen({ data, loading, error, onReload, onSave, onDelete, onToggle }: RulesScreenProps) {
  const [editing, setEditing] = useState<StandingRule | 'new' | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const rules = data?.rules ?? [];
  const scopes: Array<string | null> = [null, ...[...new Set(rules.map((r) => r.project_slug).filter((p): p is string => p !== null))].sort()];

  return (
    <>
      <PageHeader
        title="Rules"
        subtitle="Added to every prompt"
        actions={
          <Button size="sm" variant="primary" icon="plus" onClick={() => setEditing('new')} disabled={!data}>
            Add rule
          </Button>
        }
      />
      <PageBody>

        {error && !data ? (
          <Banner tone="error" title="Couldn't load your rules" live action={<Button size="sm" icon="refresh" onClick={onReload}>Try again</Button>}>
            {error}
          </Banner>
        ) : null}
        {loading && !data ? <SkeletonCards count={2} label="Loading your rules" /> : null}

        {data && !rules.length ? (
          <EmptyState
            icon="rules"
            tone="accent"
            title="No rules yet"
            action={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Add your first rule</Button>}
          >
            For example: &ldquo;Run the tests before saying a task is done.&rdquo;
          </EmptyState>
        ) : null}

        {data && rules.length
          ? scopes.map((scope) => {
              const list = rules.filter((r) => r.project_slug === scope).sort((a, b) => a.priority - b.priority);
              const on = list.filter((r) => r.enabled).length;
              const limit = scope === null ? data.limits.global : data.limits.perProject;
              const hid = `scope-${scope ?? 'all'}`;
              return (
                <section key={hid} aria-labelledby={hid} className="mt-6 first-of-type:mt-0">
                  <SectionHeading id={hid} action={<span className="text-sm text-ink-2 tabular">{on} of {limit} on</span>}>
                    {scopeLabel(scope)}
                  </SectionHeading>
                  <Card padded={false}>
                    <ul>
                      {list.map((r) => (
                        <RuleRow
                          key={r.rule_id}
                          rule={r}
                          atLimit={on >= limit}
                          onToggle={(v) => onToggle(r, v)}
                          onEdit={() => setEditing(r)}
                        />
                      ))}
                    </ul>
                  </Card>
                </section>
              );
            })
          : null}

        {data && rules.length ? (
          <Button className="mt-6" icon="eye" onClick={() => setPreviewOpen(true)}>
            See what agents receive
          </Button>
        ) : null}

        <p className="mt-6 text-sm">
          <Link href="/app/decisions" className="text-ink-2 underline underline-offset-4 hover:text-ink">
            Decisions sessions have proposed
          </Link>
        </p>
      </PageBody>

      {data ? (
        <>
          <RuleSheet
            open={editing !== null}
            rule={editing === 'new' ? null : editing}
            data={data}
            onClose={() => setEditing(null)}
            onSave={async (input) => {
              await onSave(input);
              setEditing(null);
            }}
            onDelete={async (id) => {
              await onDelete(id);
              setEditing(null);
            }}
          />
          <PreviewSheet open={previewOpen} onClose={() => setPreviewOpen(false)} data={data} />
        </>
      ) : null}
    </>
  );
}

function RuleRow({ rule, atLimit, onToggle, onEdit }: { rule: StandingRule; atLimit: boolean; onToggle: (v: boolean) => Promise<void>; onEdit: () => void }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  return (
    <li className="flex items-center gap-2 border-b border-line py-2 pr-2 pl-3 last:border-b-0 sm:pl-4">
      <Switch
        checked={rule.enabled}
        labelledBy={id}
        disabled={busy || (!rule.enabled && atLimit)}
        describedBy={!rule.enabled && atLimit ? `${id}-limit` : undefined}
        onChange={async (v) => {
          setBusy(true);
          try {
            await onToggle(v);
          } finally {
            setBusy(false);
          }
        }}
      />
      <div className="min-w-0 flex-1 py-1">
        <p id={id} className={cn('wrap-anywhere', rule.enabled ? 'text-ink' : 'text-ink-2')}>
          {rule.body}
        </p>
        {!rule.enabled && atLimit ? (
          <p id={`${id}-limit`} className="text-xs text-ink-2">
            Limit reached. Turn another rule off first.
          </p>
        ) : null}
      </div>
      <IconButton icon="edit" label={`Edit rule: ${rule.body}`} onClick={onEdit} />
    </li>
  );
}

function RuleSheet({
  open,
  rule,
  data,
  onClose,
  onSave,
  onDelete,
}: {
  open: boolean;
  rule: StandingRule | null;
  data: RulesView;
  onClose: () => void;
  onSave: (input: RuleInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [scope, setScope] = useState<string>('__all');
  const [body, setBody] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scopeId = useId();
  const enabledId = useId();

  useEffect(() => {
    if (!open) return;
    setScope(rule?.project_slug ?? '__all');
    setBody(rule?.body ?? '');
    setEnabled(rule?.enabled ?? true);
    setError(null);
  }, [open, rule]);

  const project = scope === '__all' ? null : scope;
  const others = data.rules.filter((r) => r.project_slug === project && r.enabled && r.rule_id !== rule?.rule_id).length;
  const limit = project === null ? data.limits.global : data.limits.perProject;
  const overLimit = enabled && others >= limit;
  const tooLong = body.length > data.limits.bodyChars;

  const preview = enabled && body.trim() ? formatPreviewLines([{ kind: 'RULE', text: body.trim() }]) : '';

  return (
    <Sheet
      open={open}
      onClose={onClose}
      dismissible={!busy}
      title={rule ? 'Edit rule' : 'Add a rule'}
      footer={
        <>
          {rule ? (
            <Button
              variant="danger-soft"
              icon="trash"
              loading={busy === 'delete'}
              disabled={!!busy}
              onClick={async () => {
                setBusy('delete');
                setError(null);
                try {
                  await onDelete(rule.rule_id);
                } catch (e) {
                  setError(e instanceof Error ? e.message : 'Could not delete the rule.');
                } finally {
                  setBusy(null);
                }
              }}
              className="sm:mr-auto"
            >
              Delete
            </Button>
          ) : null}
          <Button onClick={onClose} disabled={!!busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon="check"
            loading={busy === 'save'}
            disabled={!body.trim() || tooLong || overLimit || !!busy}
            onClick={async () => {
              setBusy('save');
              setError(null);
              try {
                await onSave({ rule_id: rule?.rule_id, project_slug: project, body: body.trim(), enabled });
              } catch (e) {
                setError(e instanceof Error ? e.message : 'Could not save the rule.');
              } finally {
                setBusy(null);
              }
            }}
          >
            {rule ? 'Save rule' : 'Add rule'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <TextArea
          label="Rule"
          value={body}
          onValueChange={setBody}
          maxChars={data.limits.bodyChars}
          rows={4}
          placeholder="For example: Ask before adding a new dependency."
          hint="Sessions get this with every prompt, so keep it to one short instruction."
          autoFocus
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={scopeId} className="text-sm font-medium text-ink">
            Where it applies
          </label>
          <select
            id={scopeId}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            disabled={!!rule}
            aria-describedby={`${scopeId}-hint`}
            className="h-12 w-full rounded-xl border border-line-strong/70 bg-surface px-3 text-base text-ink focus:border-accent focus:ring-3 focus:ring-accent/25 focus:outline-none disabled:opacity-60"
          >
            <option value="__all">Every project</option>
            {data.projects.map((p) => (
              <option key={p} value={p}>
                Only {p}
              </option>
            ))}
          </select>
          <p id={`${scopeId}-hint`} className="text-xs text-ink-2">
            {rule
              ? 'A saved rule stays where it is. To use it elsewhere, add it there and delete this one.'
              : data.projects.length
                ? `Pick a project to keep the rule to that project. Up to ${data.limits.global} rules can be on for every project, plus ${data.limits.perProject} for each single project.`
                : 'A project can have rules of its own once a session has run in it.'}
          </p>
        </div>
        {rule ? (
          <div className="flex items-center justify-between gap-3">
            <span id={enabledId} className="text-sm font-medium text-ink">
              Turned on
            </span>
            <Switch checked={enabled} onChange={setEnabled} labelledBy={enabledId} />
          </div>
        ) : null}
        {overLimit ? (
          <Banner tone="warn" title={`${limit} rules are already on for ${project === null ? 'every project' : project}`}>
            {rule ? 'Turn one off, or save this one switched off.' : 'Turn one off first.'}
          </Banner>
        ) : null}
        {error ? (
          <Banner tone="error" title="Not saved" live>
            {error}
          </Banner>
        ) : null}
        {preview ? (
          <details className="text-sm">
            <summary className="cursor-pointer py-1 text-ink-2 underline underline-offset-4">See the exact text a session gets</summary>
            <div className="mt-2">
              <CodeBlock text={preview} wrap />
            </div>
          </details>
        ) : null}
      </div>
    </Sheet>
  );
}

function PreviewSheet({ open, onClose, data }: { open: boolean; onClose: () => void; data: RulesView }) {
  const [project, setProject] = useState<string>(data.projects[0] ?? '__all');
  const selectId = useId();
  const p = project === '__all' ? null : project;
  const text = formatPreviewLines(rulesFor(data.rules, p).map((r) => ({ kind: 'RULE' as const, text: r.body })));
  const tokens = estimateTokens(text);
  return (
    <Sheet open={open} onClose={onClose} size="lg" title="What agents receive" description="Added to each prompt, before the agent reads it. Decisions you approve appear here too.">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor={selectId} className="text-sm font-medium text-ink">
            For a session in
          </label>
          <select
            id={selectId}
            value={project}
            onChange={(e) => setProject(e.target.value)}
            className="h-12 w-full rounded-xl border border-line-strong/70 bg-surface px-3 text-base text-ink focus:border-accent focus:ring-3 focus:ring-accent/25 focus:outline-none"
          >
            {data.projects.map((pr) => (
              <option key={pr} value={pr}>
                {pr}
              </option>
            ))}
            <option value="__all">Any project with no rules of its own</option>
          </select>
        </div>
        {text ? <CodeBlock text={text} wrap copy label="Sync block" /> : <p className="text-ink-2">No rules are on, so nothing is added.</p>}
        <p className="text-sm text-ink-2 tabular">
          About {tokens} of {SYNC_TOKEN_BUDGET} tokens.
        </p>
      </div>
    </Sheet>
  );
}
