// Draws the toolbar and store icons: the app mark (same drawing as apps/web/src/app/icon.svg) in two
// states, "lit" (the site answered) and "off" (no reading: not set up, signed out, or unreachable).
// No dependencies: signed-distance shapes, 4x4 supersampling, zlib from Node. The PNGs are committed;
// run this only when the drawing changes:  npm run icons -w @dashlamp/extension
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'src', 'icons');

const LIT = { bg: [0x2e, 0x49, 0xc9], fg: [0xff, 0xff, 0xff], lamp: [0xf0, 0xb4, 0x3f] };
// Off: the same mark in the app's neutral greys, lamp dark. Readable on light and dark toolbars.
const OFF = { bg: [0x6b, 0x70, 0x79], fg: [0xf6, 0xf6, 0xf3], lamp: [0x3a, 0x3e, 0x45] };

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
function shade(x, y, pal) {
  if (sdRoundRect(x, y, 16, 16, 16, 16, 9) > 0) return null;
  let c = pal.bg;
  if (Math.abs(sdRoundRect(x, y, 15, 14.75, 7.5, 5.25, 2.2)) <= 1) c = pal.fg;
  if (sdSegment(x, y, 12, 24, 18.5, 24) <= 1 || sdSegment(x, y, 15.25, 20, 15.25, 24) <= 1) c = pal.fg;
  const d = len(x - 22.5, y - 9.5);
  if (d <= 4.6 + 1.1) c = pal.bg;
  if (d <= 4.6 - 1.1) c = pal.lamp;
  return c;
}

/** `art` is the drawing's size in pixels inside a `size` canvas (store icons keep a clear margin). */
function render(size, pal, art = size) {
  const px = new Uint8Array(size * size * 4);
  const ss = 4;
  const off = (size - art) / 2;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = ((i - off + (sx + 0.5) / ss) / art) * 32;
          const v = ((j - off + (sy + 0.5) / ss) / art) * 32;
          const c = u < 0 || v < 0 || u > 32 || v > 32 ? null : shade(u, v, pal);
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
  const o = Buffer.alloc(12 + data.length);
  o.writeUInt32BE(data.length, 0);
  o.write(type, 4, 'ascii');
  data.copy(o, 8);
  o.writeUInt32BE(crc32(o.subarray(4, 8 + data.length)), 8 + data.length);
  return o;
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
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

/** A full-bleed cobalt tile with the mark in the middle (store promo tile: no text, edge to edge). */
function renderTile(w, h, art) {
  const px = new Uint8Array(w * h * 4);
  const ss = 4;
  const ox = (w - art) / 2;
  const oy = (h - art) / 2;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const u = ((i - ox + (sx + 0.5) / ss) / art) * 32;
          const v = ((j - oy + (sy + 0.5) / ss) / art) * 32;
          const c = (u >= 0 && v >= 0 && u <= 32 && v <= 32 && shade(u, v, LIT)) || LIT.bg;
          r += c[0]; g += c[1]; b += c[2];
        }
      }
      const n = ss * ss;
      const k = (j * w + i) * 4;
      px[k] = Math.round(r / n);
      px[k + 1] = Math.round(g / n);
      px[k + 2] = Math.round(b / n);
      px[k + 3] = 255;
    }
  }
  return px;
}

function pngWH(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Store images that are not part of the package: they live in store/images, outside src/.
const storeImages = join(here, '..', 'store', 'images');
mkdirSync(storeImages, { recursive: true });
writeFileSync(join(storeImages, 'logo-300.png'), png(300, render(300, LIT)));
console.log('wrote store/images/logo-300.png (300x300, Edge logo)');
writeFileSync(join(storeImages, 'promo-small-440x280.png'), pngWH(440, 280, renderTile(440, 280, 200)));
console.log('wrote store/images/promo-small-440x280.png (small promo tile)');
writeFileSync(join(storeImages, 'promo-marquee-1400x560.png'), pngWH(1400, 560, renderTile(1400, 560, 380)));
console.log('wrote store/images/promo-marquee-1400x560.png (marquee / large promo tile)');

const outputs = [
  // Toolbar (16 and 32 for 1x and 2x screens), both states.
  ['lamp-16.png', 16, LIT],
  ['lamp-32.png', 32, LIT],
  ['lamp-off-16.png', 16, OFF],
  ['lamp-off-32.png', 32, OFF],
  // Extensions page and notifications.
  ['lamp-48.png', 48, LIT],
  // Store and install dialog: 128 canvas, 96 drawing, as the Chrome Web Store asks.
  ['lamp-128.png', 128, LIT, 96],
];
mkdirSync(out, { recursive: true });
for (const [name, size, pal, art] of outputs) {
  writeFileSync(join(out, name), png(size, render(size, pal, art)));
  console.log(`wrote src/icons/${name} (${size}x${size})`);
}
