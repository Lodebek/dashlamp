/** The public demo's words and pretend account: nothing about how it is made, and decks that match the story. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IDS, queueView, updatedDeck, worldAt } from '@/components/demo/account';
import figures from '@/components/demo/figures.json';
import { INSTRUCTIONS } from '@/components/demo/strings';
import { canShareFile } from '@/lib/file-share';
import { groupQueue } from '@/lib/queue-groups';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sources = [
  ...fs.readdirSync(path.join(WEB, 'src/components/demo')).map((f) => `src/components/demo/${f}`),
  'src/app/demo/page.tsx',
  'src/app/demo/screen/page.tsx',
];
const deck = (name: string) => fs.readFileSync(path.join(WEB, 'public/demo-files', name)).toString('latin1');

describe('the demo page', () => {
  it('says nothing about how it is made', () => {
    for (const file of sources) {
      const text = fs.readFileSync(path.join(WEB, file), 'utf8');
      for (const never of ['throwaway', 'pretend PC', 'same code the real', 'simulated', 'milliseconds']) {
        expect(text.toLowerCase(), `${file} says "${never}"`).not.toContain(never.toLowerCase());
      }
    }
  });

  it('gives instructions of at most 12 words', () => {
    for (const line of Object.values(INSTRUCTIONS)) expect(line.split(/\s+/).length).toBeLessThanOrEqual(12);
  });

  it('starts with a busy account: working, new results and two idle, on two computers', () => {
    const { items } = queueView(worldAt(1, 1_900_000_000), 1_900_000_000);
    const g = groupQueue(items);
    expect([g.working.length, g.new.length, g.idle.length, g.needs.length]).toEqual([1, 1, 2, 0]);
    expect(new Set(items.map((i) => i.pc_device_id))).toEqual(new Set([IDS.desktop, IDS.laptop]));
  });

  it('ships two six-page decks, and the new figures swap into the first without moving a byte', () => {
    const first = deck('quarterly-review.pdf');
    const company = deck('quarterly-review-company-colors.pdf');
    for (const pdf of [first, company]) expect(pdf.match(/\/Type \/Page /g)).toHaveLength(6);
    const updated = Buffer.from(updatedDeck(Buffer.from(first, 'latin1'))).toString('latin1');
    expect(updated).toHaveLength(first.length);
    for (const c of figures.changes) {
      expect(c.to).toHaveLength(c.from.length);
      expect(first).toContain(`(${c.from})`);
      expect(updated).not.toContain(c.from);
      expect(company).toContain(`(${c.to})`);
    }
    expect(updated).toContain(` 150 ${figures.septemberBar.to} re f`);
  });
});

describe('sharing a file', () => {
  const file = { type: 'pdf' as const, bytes: new Uint8Array([37, 80, 68, 70]) };
  it('is offered only when the browser says it can share that file', () => {
    expect(canShareFile('a.pdf', file)).toBe(false);
    const asked: File[] = [];
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { share: async () => {}, canShare: (d: { files: File[] }) => (asked.push(...d.files), true) },
    });
    expect(canShareFile('a.pdf', file)).toBe(true);
    expect([asked[0]!.name, asked[0]!.type, asked[0]!.size]).toEqual(['a.pdf', 'application/pdf', 4]);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { share: async () => {}, canShare: () => false } });
    expect(canShareFile('a.pdf', file)).toBe(false);
  });
});
