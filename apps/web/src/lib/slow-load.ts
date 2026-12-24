/**
 * The slow-load recorder. When a page was slow to appear, or its data slow to arrive, the browser's
 * own timings are kept on this device so there is something to look at afterwards. Numbers and
 * script or style file names only: no titles, no queries, no ids, nothing of the person's.
 * Nothing is sent anywhere. Shown under Settings, "Slow loads".
 */
export const SLOW_LOADS_KEY = 'dashlamp-slow-loads';
export const SLOW_PAINT_MS = 3000;
export const SLOW_DATA_MS = 5000;
const KEEP = 5;

const NAV_FIELDS = [
  'startTime', 'workerStart', 'fetchStart', 'domainLookupStart', 'domainLookupEnd', 'connectStart', 'connectEnd',
  'requestStart', 'responseStart', 'responseEnd', 'domInteractive', 'domContentLoadedEventEnd', 'loadEventEnd',
  'transferSize',
] as const;

export interface TimedFile {
  file: string;
  ms: number;
}

export interface LoadRecord {
  /** When, in milliseconds since 1970. */
  at: number;
  /** The path only, with ids replaced. */
  page: string;
  /** navigate, reload or back_forward. */
  type?: string;
  delivery?: string;
  nav: Partial<Record<(typeof NAV_FIELDS)[number], number>>;
  /** Milliseconds from the start of the navigation. Absent where the browser does not say (Safari). */
  firstPaint?: number;
  firstContentfulPaint?: number;
  firstData?: number;
  slowestStyle?: TimedFile;
  slowestScript?: TimedFile;
  /** The tab was in the background for part of the load, which delays painting. */
  hidden?: boolean;
  /** How long the page had been loading when this was written. */
  waited: number;
}

/** The parts of a PerformanceEntry this reads. */
export interface Entry {
  name: string;
  entryType: string;
  startTime: number;
  duration?: number;
  responseEnd?: number;
  initiatorType?: string;
  type?: string;
  deliveryType?: string;
  [key: string]: unknown;
}

export interface LoadInput {
  entries: Entry[];
  path: string;
  at: number;
  now: number;
  hidden: boolean;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);

/** The last part of an address: no host, folders, query or fragment. */
export function fileName(url: string): string {
  return (url.split(/[?#]/)[0] ?? '').split('/').pop()?.slice(0, 80) || '?';
}

const slowest = (list: Entry[]): TimedFile | undefined => {
  const e = list.reduce<Entry | undefined>((a, b) => (a && (a.duration ?? 0) >= (b.duration ?? 0) ? a : b), undefined);
  return e ? { file: fileName(e.name), ms: Math.round(e.duration ?? 0) } : undefined;
};

export function buildRecord({ entries, path, at, now, hidden }: LoadInput): LoadRecord {
  const navEntry = entries.find((e) => e.entryType === 'navigation');
  const resources = entries.filter((e) => e.entryType === 'resource');
  const paint = (name: string) => num(entries.find((e) => e.entryType === 'paint' && e.name === name)?.startTime);
  const nav: LoadRecord['nav'] = {};
  for (const f of NAV_FIELDS) {
    const v = num(navEntry?.[f]);
    if (v !== undefined) nav[f] = v;
  }
  const answers = resources
    .filter((e) => /\/api\/v1\//.test(e.name) && (e.responseEnd ?? 0) > 0)
    .map((e) => e.responseEnd!);
  const record: LoadRecord = {
    at,
    page: path.split(/[?#]/)[0]!.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id'),
    nav,
    waited: Math.round(now),
  };
  const set = <K extends keyof LoadRecord>(k: K, v: LoadRecord[K] | undefined) => {
    if (v !== undefined && v !== '') record[k] = v;
  };
  set('type', navEntry?.type);
  set('delivery', navEntry?.deliveryType);
  set('firstPaint', paint('first-paint'));
  set('firstContentfulPaint', paint('first-contentful-paint'));
  set('firstData', answers.length ? Math.round(Math.min(...answers)) : undefined);
  set('slowestStyle', slowest(resources.filter((e) => /\.css(\?|$)/.test(e.name))));
  set('slowestScript', slowest(resources.filter((e) => e.initiatorType === 'script' || /\.js(\?|$)/.test(e.name))));
  if (hidden) record.hidden = true;
  return record;
}

/** Whether this load was slow enough to keep. `expectsData` is false for pages that read nothing. */
export function isSlow(r: LoadRecord, expectsData: boolean): boolean {
  // Without paint timings, the arrival of the page itself is what there is to go by.
  const appeared = r.firstContentfulPaint ?? r.nav.responseEnd;
  if (appeared !== undefined && appeared > SLOW_PAINT_MS) return true;
  if (!expectsData) return false;
  return (r.firstData ?? r.waited) > SLOW_DATA_MS;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** One record as a line a person can read. */
export function describeLoad(r: LoadRecord): string {
  const when = new Date(r.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const fcp = r.firstContentfulPaint;
  const parts = [
    fcp !== undefined
      ? `${r.type === 'reload' ? 'reloaded page' : 'page'} took ${seconds(fcp)} to appear.`
      : `${r.type === 'reload' ? 'page was reloaded' : 'page was opened'}; this browser does not say when it appeared.`,
  ];
  if (r.nav.responseEnd !== undefined) parts.push(`Waiting for the page itself: ${seconds(r.nav.responseEnd)}.`);
  if (r.slowestStyle) parts.push(`Styles: ${seconds(r.slowestStyle.ms)}.`);
  if (r.firstData !== undefined) {
    if (fcp === undefined) parts.push(`First data: ${seconds(r.firstData)} after the start.`);
    else if (r.firstData >= fcp) parts.push(`First data: ${seconds(r.firstData - fcp)} after that.`);
    else parts.push(`First data: ${seconds(fcp - r.firstData)} before that.`);
  } else if (r.page.startsWith('/app')) {
    parts.push(`No data had arrived after ${seconds(r.waited)}.`);
  }
  if (r.hidden) parts.push('The tab was in the background for part of this.');
  return `${when}: ${parts.join(' ')}`;
}

/** Newest first. Anything unreadable counts as nothing kept. */
export function readSlowLoads(): LoadRecord[] {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(SLOW_LOADS_KEY) ?? '[]');
    return Array.isArray(v) ? (v as LoadRecord[]).filter((r) => r && typeof r.at === 'number' && typeof r.page === 'string' && !!r.nav) : [];
  } catch {
    return [];
  }
}

/** Adds a record, or replaces the one for the same load, keeping the newest five. */
export function keepSlowLoad(record: LoadRecord): void {
  try {
    const others = readSlowLoads().filter((r) => r.at !== record.at);
    window.localStorage.setItem(SLOW_LOADS_KEY, JSON.stringify([record, ...others].slice(0, KEEP)));
  } catch {
    // No storage: nothing is kept.
  }
}

export function clearSlowLoads(): void {
  try {
    window.localStorage.removeItem(SLOW_LOADS_KEY);
  } catch {
    // Nothing could have been kept.
  }
}
