// Writes the public demo's two sample decks, six pages each: public/demo-files/quarterly-review.pdf
// (first colors) and quarterly-review-company-colors.pdf. The company and every number are invented.
//   node apps/web/scripts/make-demo-decks.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { changes, septemberBar } = JSON.parse(fs.readFileSync(path.join(root, 'src/components/demo/figures.json'), 'utf8'));
const [month, total] = changes;

const W = 960;
const H = 540;
const rgb = (hex) => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
const esc = (t) => t.replace(/[\\()]/g, '\\$&');

/** The first colors are a plain blue and grey; the company's are a deep teal and a warm orange. */
const PALETTES = {
  first: { band: '#3b5bdb', accent: '#748ffc', ink: '#1f2430', soft: '#eef1fb', muted: '#6b7280', paper: '#ffffff' },
  company: { band: '#0b4f4a', accent: '#e8722a', ink: '#132a28', soft: '#f6efe4', muted: '#5f6f6c', paper: '#fdfbf7' },
};

function pages(p, figures) {
  const rect = (x, y, w, h, c) => `${rgb(c)} rg ${x} ${y} ${w} ${h} re f`;
  const text = (t, size, x, y, c = p.ink, bold = false) => `BT ${rgb(c)} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${y} Td (${esc(t)}) Tj ET`;
  const frame = (title, n) => [
    rect(0, 0, W, H, p.paper),
    rect(0, H - 96, W, 96, p.band),
    text(title, 34, 56, H - 61, '#ffffff', true),
    rect(56, H - 108, 90, 6, p.accent),
    text('Marlow & Finch Supply Co.', 13, 56, 28, p.muted),
    text(`${n} / 6`, 13, W - 84, 28, p.muted),
  ];
  const card = (x, y, label, value, note) => [
    rect(x, y, 270, 170, p.soft),
    rect(x, y + 164, 270, 6, p.accent),
    text(label, 17, x + 22, y + 128, p.muted),
    text(value, 36, x + 22, y + 72, p.ink, true),
    text(note, 15, x + 22, y + 34, p.muted),
  ];
  const bar = (x, label, value, h) => [rect(x, 112, 150, h, label === 'September' ? p.accent : p.band), text(value, 24, x + 18, 124 + h, p.ink, true), text(label, 17, x + 36, 84, p.muted)];
  const table = (head, rows) => [
    rect(56, 344, W - 112, 46, p.band),
    ...head.map((h, i) => text(h, 17, 76 + i * 280, 360, '#ffffff', true)),
    ...rows.flatMap((r, n) => [rect(56, 290 - n * 54, W - 112, 46, n % 2 ? p.paper : p.soft), ...r.map((c, i) => text(c, 18, 76 + i * 280, 306 - n * 54))]),
  ];
  const bullets = (items) => items.flatMap((t, i) => [rect(58, 366 - i * 68, 14, 14, p.accent), text(t, 22, 92, 366 - i * 68)]);
  return [
    [
      rect(0, 0, W, H, p.band),
      rect(64, 312, 140, 8, p.accent),
      text('Quarterly Review', 62, 64, 232, '#ffffff', true),
      text('July to September', 28, 64, 178, '#ffffff'),
      text('Marlow & Finch Supply Co.', 20, 64, 60, '#ffffff'),
    ],
    [...frame('The headline numbers', 2), ...card(56, 190, 'Quarter revenue', figures.total, 'Up on last quarter'), ...card(345, 190, 'Orders', '3,482', '212 more than spring'), ...card(634, 190, 'Repeat customers', '61%', 'Was 57%')],
    [...frame('Revenue by month', 3), rect(56, 110, W - 112, 2, p.muted), ...bar(150, 'July', '$382,000', 229), ...bar(405, 'August', '$404,000', 242), ...bar(660, 'September', figures.month, figures.bar)],
    [
      ...frame('Regions', 4),
      ...table(
        ['Region', 'Orders', 'Against plan'],
        [
          ['North', '1,104', 'Ahead by 6%'],
          ['Central', '988', 'On plan'],
          ['Coast', '842', 'Ahead by 3%'],
          ['South', '548', 'Behind by 4%'],
        ],
      ),
    ],
    [...frame('What went well', 5), ...bullets(['Delivery times fell from four days to three', 'The new catalogue brought back older accounts', 'Returns were the lowest in two years', 'Two trade shows paid for themselves'])],
    [
      ...frame('Costs and next quarter', 6),
      ...table(
        ['Cost', 'This quarter', 'Next quarter'],
        [
          ['Stock', '$640,000', '$655,000'],
          ['Shipping', '$96,000', '$102,000'],
          ['People', '$231,000', '$238,000'],
        ],
      ),
      text('Next: open the South depot and hire two drivers.', 22, 56, 92, p.ink, true),
    ],
  ].map((l) => l.join('\n'));
}

function pdf(list) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${list.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${list.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  for (const content of list) {
    const n = objs.length + 1;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${n + 1} 0 R >>`);
    objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

const out = path.join(root, 'public/demo-files');
fs.mkdirSync(out, { recursive: true });
// The first deck has the first figures; the recolored one comes after the spreadsheets, so it has the new ones.
fs.writeFileSync(path.join(out, 'quarterly-review.pdf'), pdf(pages(PALETTES.first, { month: month.from, total: total.from, bar: septemberBar.from })), 'latin1');
fs.writeFileSync(path.join(out, 'quarterly-review-company-colors.pdf'), pdf(pages(PALETTES.company, { month: month.to, total: total.to, bar: septemberBar.to })), 'latin1');
console.log('Wrote two decks to', out);
