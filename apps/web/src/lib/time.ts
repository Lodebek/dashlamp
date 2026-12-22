import type { UnixSeconds } from './core';

export const nowSeconds = (): UnixSeconds => Math.floor(Date.now() / 1000);

/** "just now", "4 min", "1 h 5 min", "3 h", "2 days". Used after words like "waiting". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${Math.max(1, m)} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h < 6) return rem ? `${h} h ${rem} min` : `${h} h`;
  if (h < 48) return `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} days`;
}

/** "just now", "4 min ago", "2 h ago", "yesterday", "12 Dec". */
export function formatAgo(at: UnixSeconds, now: UnixSeconds): string {
  const s = now - at;
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  if (h < 48) return 'yesterday';
  return formatDate(at);
}

const clockFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** "14:02" or "2:02 PM", following the reader's locale. */
export const formatClock = (at: UnixSeconds) => clockFmt.format(at * 1000);
/** "19 Dec" or "Dec 19". */
export const formatDate = (at: UnixSeconds) => dateFmt.format(at * 1000);
/** For tooltips and copied details. */
export const formatFull = (at: UnixSeconds) => fullFmt.format(at * 1000);
export const toIso = (at: UnixSeconds) => new Date(at * 1000).toISOString();

/** "2,431" with the reader's digit grouping. */
export const formatCount = (n: number) => n.toLocaleString();
