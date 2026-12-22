/**
 * Makes a VAPID key pair for notifications (Web Push), for an operator setting up a hosted copy.
 *
 *   node scripts/make-vapid-keys.mjs <file for the private key>
 *
 * Prints the public key (it is public: every browser that turns notifications on receives it) and
 * writes the private key to the file you name, never to the terminal, so it does not end up in a
 * scrollback buffer or a shared log. The file must not exist yet. Then, for each environment:
 *
 *   VAPID_PUBLIC_KEY   the printed value (a plain variable)
 *   VAPID_PRIVATE_KEY  the file's contents, set as a secret; then delete the file
 *   VAPID_SUBJECT      the site's https origin, e.g. https://app.example.com
 *                      (optional where the platform sets AMPLIFY_APP_URL)
 *
 * Keep one pair per environment for good: a new pair silently stops every device that turned
 * notifications on with the old one, until each turns them on again.
 *
 * Only node:crypto; the keys are a P-256 pair, the public key as the 65-byte uncompressed point and
 * the private key as the 32-byte scalar, both base64url without padding (what browsers and
 * packages/server/src/push/webpush.ts expect).
 */
import { createECDH } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const target = process.argv[2];
if (!target || target.startsWith('-')) {
  console.error('Usage: node scripts/make-vapid-keys.mjs <file for the private key>');
  console.error('The private key goes into that file, never to the screen.');
  process.exit(2);
}
const path = resolve(target);
if (existsSync(path)) {
  console.error(`${path} already exists. Name a new file; this script never overwrites one.`);
  process.exit(1);
}

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
let d = ecdh.getPrivateKey();
if (d.length < 32) d = Buffer.concat([Buffer.alloc(32 - d.length), d]); // keep leading zero bytes
const publicKey = ecdh.getPublicKey().toString('base64url');
const privateKey = d.toString('base64url');

// 'wx': fail rather than overwrite, even if the file appeared since the check above.
// Mode 0o600 limits who can read it where the file system supports that.
writeFileSync(path, `${privateKey}\n`, { flag: 'wx', mode: 0o600 });

console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log('');
console.log(`The private key is in ${path}.`);
console.log('Set it as the secret VAPID_PRIVATE_KEY for the environment, then delete the file.');
