// Builds the zip to upload to the Chrome Web Store and to Microsoft Edge Add-ons (the same file).
//
//   npm run zip -w @dashlamp/extension         writes apps/extension/dist/dashlamp-<version>.zip
//
// The zip holds exactly the files under src/, manifest.json at its root, paths with forward
// slashes. It refuses to build if the manifest names localhost or anything a store rejects.
// No dependencies: the zip is written here with Node's own zlib. Timestamps are fixed, so the
// same source always gives the same bytes (and the same SHA-256, printed at the end).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';
import { EXT_ROOT, SRC, packageFiles } from '../scripts/files.mjs';
import { chatPatterns } from '../src/sites/index.js';

/** The one kind of DashLamp site the store build may ask for. */
const DASHLAMP_SITE = 'https://*.amplify.app/*';
/** Granted at install. Anything more here is a new warning for everyone who installs or updates. */
const INSTALL_PERMISSIONS = ['storage', 'alarms', 'notifications'];
/** Asked for later, when the person switches on the thing that needs it. */
const OPTIONAL_PERMISSIONS = ['scripting'];

/** Problems a store would reject, or that must never ship. */
export function checkManifest(/** @type {any} */ m) {
  const problems = [];
  if (m.manifest_version !== 3) problems.push('manifest_version must be 3');
  if (!/^\d+(\.\d+){0,3}$/.test(String(m.version))) problems.push('version must be 1 to 4 dot-separated numbers');
  if (typeof m.description !== 'string' || m.description.length > 132) problems.push('description must be at most 132 characters');
  if (typeof m.name !== 'string' || m.name.length > 75) problems.push('name must be at most 75 characters');
  if (/chrome/i.test(`${m.name} ${m.description}`)) problems.push('Edge rejects "Chrome" in the name or description');
  for (const key of ['key', 'update_url', 'content_scripts', 'externally_connectable', 'web_accessible_resources', 'host_permissions']) {
    if (key in m) problems.push(`"${key}" must not be in the store manifest`);
  }
  // No host is granted at install ("host_permissions" and "content_scripts" are refused above), and
  // the only hosts that can ever be asked for are the DashLamp site and the chat sites of src/sites.
  const hosts = new Set([DASHLAMP_SITE, ...chatPatterns()]);
  for (const h of m.optional_host_permissions ?? []) {
    if (/localhost|127\.0\.0\.1|\[::1\]/.test(h)) problems.push('the store manifest must not name localhost');
    else if (!hosts.has(h)) problems.push(`host "${h}" is neither the DashLamp site nor a chat site`);
  }
  for (const p of m.permissions ?? []) if (!INSTALL_PERMISSIONS.includes(p)) problems.push(`permission "${p}" is not in the agreed list`);
  for (const p of m.optional_permissions ?? []) if (!OPTIONAL_PERMISSIONS.includes(p)) problems.push(`optional permission "${p}" is not in the agreed list`);
  for (const size of ['16', '32', '48', '128']) if (!m.icons?.[size]) problems.push(`the ${size}px icon is missing`);
  return problems;
}

// 2026-01-01 00:00, in the zip format's DOS time.
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** @param {Array<{ name: string, data: Buffer }>} entries */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const useDeflate = packed.length < data.length;
    const body = useDeflate ? packed : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(useDeflate ? 8 : 0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** Builds the store zip and returns where it is, what is in it, and its SHA-256. */
export function buildZip(outFile) {
  const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));
  const problems = checkManifest(manifest);
  if (problems.length) throw new Error(`The manifest is not ready for the stores:\n- ${problems.join('\n- ')}`);
  const files = packageFiles();
  const target = outFile ?? join(EXT_ROOT, 'dist', `dashlamp-${manifest.version}.zip`);
  const bytes = zip(files.map((name) => ({ name, data: readFileSync(join(SRC, ...name.split('/'))) })));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  return { file: target, files, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), version: manifest.version };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = buildZip(process.argv[2] ? resolve(process.argv[2]) : undefined);
  console.log(`${r.file}\n  version ${r.version}, ${r.files.length} files, ${r.bytes} bytes\n  sha256 ${r.sha256}`);
  for (const f of r.files) console.log(`  ${f}`);
}
