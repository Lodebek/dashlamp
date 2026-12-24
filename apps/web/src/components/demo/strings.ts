/**
 * Every word of the public demo's story: the instruction lines, what the person "says", what the
 * agent answers and what the pretend account holds. Change them here; the flow reads them by name.
 * An instruction line is at most 12 words.
 */
export type Step = 1 | 2 | 3 | 4 | 5;
export type Device = 'phone' | 'laptop' | 'desktop';

export const DEVICE_OF: Record<Step, Device> = { 1: 'phone', 2: 'phone', 3: 'laptop', 4: 'desktop', 5: 'laptop' };

export const INSTRUCTIONS: Record<Step, string> = {
  1: 'You need a deck for tomorrow. Tap New session.',
  2: 'Done already. Too small to judge on a phone.',
  3: 'Pick it up on the laptop. Give it the real numbers.',
  4: 'Big screen. Give it a proper look.',
  5: 'You moved three times. The conversation never noticed.',
};

export const CONTROLS = {
  marker: 'This is a demo with made-up work. Nothing here touches a real computer.',
  /** Shown on a real phone, where the demo fills the screen. */
  holding: { phone: 'Pretend this is your phone.', laptop: 'Pretend this is your laptop.', desktop: 'Pretend this is your desktop.' } satisfies Record<Device, string>,
  frame: { phone: 'Phone', laptop: 'Laptop', desktop: 'Desktop' } satisfies Record<Device, string>,
  skip: 'Skip',
  back: 'Back',
  setUp: 'Set it up for yourself',
  code: 'See the code',
  proof: 'Could someone else answer for you? Try it.',
  loading: 'Loading the demo',
  noScript: 'This demo needs JavaScript. It follows one conversation about a slide deck: started on a phone, continued on a laptop, checked on a big screen.',
};

export const TYPED = {
  ask: 'I need a quarterly review deck for tomorrow morning.',
  note: 'These may change some of your numbers.',
  colors: 'Redo it in the company colors.',
};

export const SESSION = {
  title: 'Quarterly review deck',
  project: 'quarterly-review',
  deckName: 'quarterly-review.pdf',
  folder: 'Quarterly reports',
  otherFolder: 'Documents',
  computer: 'Desktop',
  otherComputer: 'Laptop',
  /** What it is doing, while it works. */
  building: 'Putting the slides together',
  updating: 'Reading the three spreadsheets',
  recoloring: 'Applying the company colors',
};

export const AGENT = {
  onIt: 'On it. I will pull last quarter together and build the slides.',
  done: 'Done. Six slides: the headline numbers, revenue by month, regions, what went well, and costs.',
  changed: (month: { from: string; to: string }, total: { from: string; to: string }) =>
    `Your spreadsheets change two figures. September revenue is ${month.to}, not ${month.from}. The quarter total is ${total.to}, not ${total.from}.\n\nReplace the old ones?`,
  replaced: 'Done. The deck now shows the new figures.',
  recolored: 'Done. Same six slides, now in the company colors.',
};

/** The added files: names and sizes only. Nothing is read from the visitor's device. */
export const FILES = [
  { name: 'september-sales.xlsx', size: 48_300 },
  { name: 'regional-totals.xlsx', size: 31_700 },
  { name: 'quarter-costs.xlsx', size: 22_900 },
];

/** The other sessions in the pretend account, so the Queue looks like a person's. */
export const OTHERS = {
  working: { project: 'photos', title: 'Sort the holiday photos' },
  fresh: { project: 'club', title: 'Draft the club newsletter' },
  idle: { project: 'offsite', title: 'Plan the team offsite' },
  quiet: { project: 'home', title: 'Tidy the household budget' },
};

export const NOTIFICATION = { app: 'DashLamp', when: 'now', title: 'Quarterly review: new results', body: 'Ran 1 min. Tap to read the results.' };

/** The pretend share sheet. The real one is never opened by the demo. */
export const SHARE = { title: 'Share', mail: 'Mail', to: 'team@example.com', sent: 'Sent to team@example.com' };
