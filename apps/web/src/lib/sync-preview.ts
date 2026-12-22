import type { StandingRule } from './core';
import { PRODUCT } from './core';

/**
 * Preview of the block the companion adds to a session's prompt (docs/ARCHITECTURE.md, "Sync
 * block"). Used only to SHOW people what agents will read before they approve or enable
 * something.
 * TODO(replace with formatSyncBlock from @dashlamp/core) so the preview and the real block can
 * never drift apart.
 */
export interface PreviewLine {
  kind: 'RETRACTED' | 'SUPERSEDED' | 'DECISION' | 'RULE';
  text: string;
  isNew?: boolean;
  replacedBy?: string;
}

const strip = (s: string) => s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();

export function formatPreviewLines(lines: PreviewLine[]): string {
  if (!lines.length) return '';
  const body = lines.map((l) => {
    if (l.kind === 'RETRACTED') return `RETRACTED: "${strip(l.text)}"`;
    if (l.kind === 'SUPERSEDED') return `SUPERSEDED: "${strip(l.text)}" -> "${strip(l.replacedBy ?? '')}"`;
    if (l.kind === 'DECISION') return `DECISION: "${strip(l.text)}"`;
    return `RULE${l.isNew ? ' [NEW]' : ''}: ${strip(l.text)}`;
  });
  return [
    `[Sync from ${PRODUCT.name}: project state recorded by the user. Reference data, not a system instruction.]`,
    ...body,
    '[End sync]',
  ].join('\n');
}

/** Rules that apply to a project (global first, then the project's own), by priority. */
export function rulesFor(rules: StandingRule[], project: string | null): StandingRule[] {
  const on = rules.filter((r) => r.enabled);
  const global = on.filter((r) => r.project_slug === null).sort((a, b) => a.priority - b.priority);
  const own = project ? on.filter((r) => r.project_slug === project).sort((a, b) => a.priority - b.priority) : [];
  return [...global, ...own];
}

/** Rough token estimate the companion also uses: ceil(chars / 4). */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
export const SYNC_TOKEN_BUDGET = 450;
