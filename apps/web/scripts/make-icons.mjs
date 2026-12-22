// Rasterises the app mark (same drawing as src/app/icon.svg) to the PNGs the web manifest and
// iOS need. No dependencies: signed-distance shapes, 4x4 supersampling, zlib from Node.
// Run with: npm run icons -w @dashlamp/web
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const ACCENT = [0x2e, 0x49, 0xc9];
const WHITE = [0xff, 0xff, 0xff];
const AMBER = [0xf0, 0xb4, 0x3f];

const len = (x, y) => Math.hypot(x, y);
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return len(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax, pay = py - ay, bax = bx - ax, bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return len(pax - bax * h, pay - bay * h);
}

/** Colour at a point in the 32x32 design space, or null for transparent. */
function shade(x, y, fullBleed) {
  let c = null;
  const inBg = fullBleed ? x >= 0 && x <= 32 && y >= 0 && y <= 32 : sdRoundRect(x, y, 16, 16, 16, 16, 9) <= 0;
  if (inBg) c = ACCENT;
  // Screen outline: rect x 7.5..22.5, y 9.5..20, radius 2.2, stroke 2.
  if (Math.abs(sdRoundRect(x, y, 15, 14.75, 7.5, 5.25, 2.2)) <= 1) c = WHITE;
  // Stand.
  if (sdSegment(x, y, 12, 24, 18.5, 24) <= 1 || sdSegment(x, y, 15.25, 20, 15.25, 24) <= 1) c = WHITE;
  // Amber light with an accent ring that separates it from the screen.
  const d = len(x - 22.5, y - 9.5);
  if (d <= 4.6 + 1.1) c = ACCENT;
  if (d <= 4.6 - 1.1) c = AMBER;
  return c;
}

function render(size, { fullBleed = false, scale = 1 } = {}) {
  const px = new Uint8Array(size * size * 4);
  const ss = 4;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          // Map to design space, shrinking the drawing (not the background) by `scale`.
          const u = ((i + (sx + 0.5) / ss) / size) * 32;
          const v = ((j + (sy + 0.5) / ss) / size) * 32;
          const bg = fullBleed ? ACCENT : sdRoundRect(u, v, 16, 16, 16, 16, 9) <= 0 ? ACCENT : null;
          const ux = 16 + (u - 16) / scale;
          const vy = 16 + (v - 16) / scale;
          let c = shade(ux, vy, true);
          if (c === ACCENT || c === null) c = bg;
          if (c) {
            r += c[0]; g += c[1]; b += c[2]; a += 255;
          }
        }
      }
      const n = ss * ss;
      const k = (j * size + i) * 4;
      const cov = a / n;
      px[k] = cov ? Math.round((r / n) * (255 / cov)) : 0;
      px[k + 1] = cov ? Math.round((g / n) * (255 / cov)) : 0;
      px[k + 2] = cov ? Math.round((b / n) * (255 / cov)) : 0;
      px[k + 3] = Math.round(cov);
    }
  }
  return px;
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outputs = [
  ['public/icons/icon-192.png', 192, {}],
  ['public/icons/icon-512.png', 512, {}],
  // Maskable: full-bleed background, drawing inside the 80% safe zone.
  ['public/icons/maskable-512.png', 512, { fullBleed: true, scale: 0.78 }],
  // iOS rounds the corners itself.
  ['src/app/apple-icon.png', 180, { fullBleed: true, scale: 0.9 }],
];
for (const [rel, size, opts] of outputs) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, png(size, render(size, opts)));
  console.log(`wrote ${rel} (${size}x${size})`);
}
