// A stand-in for Antigravity's agentapi, for tests only. It records the arguments it was given.
// `mode` in its folder: "fail" (exit 1), "error" (exit 0 with an error object), "hang", else succeed.
import fs from 'node:fs';
import path from 'node:path';

const [dir, ...args] = process.argv.slice(2);
let mode = '';
try {
  mode = fs.readFileSync(path.join(dir, 'mode'), 'utf8').trim();
} catch {
  /* succeed */
}
if (mode === 'hang') await new Promise((r) => setTimeout(r, 60_000));
else if (mode === 'fail') process.exitCode = 1;
else if (mode === 'error') console.log(JSON.stringify({ error: 'ANTIGRAVITY_LS_ADDRESS is not set' }));
else fs.appendFileSync(path.join(dir, 'sent.jsonl'), JSON.stringify(args) + '\n');
