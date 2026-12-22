# @dashlamp/companion

The part of DashLamp that runs on your PC: a small background program (the daemon) and the `dashlamp` command.

When you walk away from your desk, it shows your phone which AI coding session needs you, and passes your answer back to that session. Before any answer reaches an agent, the companion checks that it was signed on a phone **you** trusted on this PC, that it is fresh, that it has not been used before, that it answers a question the agent is asking right now, and that it was signed over exactly the text this PC uploaded for that question. The server only relays answers, and nobody holding its database or a stolen token can forge one. (The web app that does the signing is served by the same service; see "Known limits" in the top-level README.) It does supply your standing rules and decision summaries, which the companion adds to each agent's context (see "What it will not do").

## Try it

From the repository root, after `npm install`:

```
npm run build -w @dashlamp/core
npm run build -w @dashlamp/companion

node packages/companion/dist/cli.js pair --server http://localhost:3210   # shows a code; approve it in the web app, then confirm the account it names (--yes to skip)
node packages/companion/dist/cli.js install-hooks                         # adds hooks to ~/.claude/settings.json (backup first)
node packages/companion/dist/cli.js start                                 # keep this window open
node packages/companion/dist/cli.js trust <fingerprint shown on your phone>
node packages/companion/dist/cli.js away on                               # or just stop typing for 3 minutes
```

`dashlamp doctor` checks the whole setup. `dashlamp help` lists every command.

To experiment without touching your real setup, point everything somewhere else:

- `DASHLAMP_HOME`: the state folder (default `~/.dashlamp`).
- `DASHLAMP_PIPE`: the local pipe name, for tests (default: a random name stored in `pipe-name.json` on Windows, `<state folder>/companion.sock` elsewhere; see "The local pipe"). Hooks read it too, so set it in the shell that starts the agent.
- `install-hooks --settings-file <path>` and `doctor --settings-file <path>`: a Claude Code settings file to use instead of `~/.claude/settings.json` (then run `claude --settings <path>`).

## What is in the state folder

| File | What it holds |
| :--- | :--- |
| `config.json` | Server URL, stop strategy, `away_after_minutes` (3), `max_listen_minutes` (120), hold timeouts (3540 s, below the 3600 s hook timeout), poll interval. |
| `credentials.json` | This PC's token and device id. Owner-only on macOS and Linux; on Windows it relies on your profile folder's default permissions (you, SYSTEM, Administrators). |
| `trusted-phones.json` | Phones you trusted, with the key and the fingerprint computed on this PC. |
| `replay-cache.json` | Ids of replies already used, kept until they would have expired anyway. |
| `cache.json` | Standing rules, decision events, sessions, unsent acknowledgements. |
| `companion.log` | Ids and outcomes only. Never reply text, agent text, prompts, tokens or keys. |
| `pipe-name.json` | Windows: the random name of the local pipe, chosen on first start. The hooks read it to find the companion. |

Every write goes to a temporary file first and is then renamed into place.

## The local pipe

Hooks talk to the companion over a local pipe. Whoever answers that pipe can approve a permission request, so who can reach it matters.

- **Windows.** Named pipes share one namespace for the whole machine, and the first process to create a name owns it. The companion therefore uses a random name (`dashlamp-<user>-<32 hex characters>`), chosen on its first start and stored in `pipe-name.json` in the state folder; the hooks read it from there (a few hundred microseconds; the hook still starts in about 50 ms, almost all of it Node itself). With no valid file the hooks connect to nothing and exit at once. This stops a process that cannot read your state folder, such as one run by another user on the same PC, from finding the pipe, or from creating it first to read hook requests and answer them. It does **not** stop a process running as you: it can read the file (and could as easily edit your agent's settings or hooks). Nor does it stop an administrator. The file inherits the state folder's permissions; under your profile folder those are you, SYSTEM and Administrators. If you point `DASHLAMP_HOME` at a folder other people can read, they can read the name too.
- **macOS and Linux.** The socket is `companion.sock` inside the state folder, which is created owner-only (0700), and the socket itself is 0600. The same limits apply: processes running as you can reach it.

## Stop strategies

- `block-when-away` (default): when you are away, a finished agent waits for your reply. At the desk it stops as usual.
- `block-always`: every finished agent waits; your next prompt at the desk lets them all go.
- `rewake`: the Stop hook runs in the background and wakes the agent when a reply arrives. Never blocks the desk.

You are "away" when you said so (`dashlamp away on`) or when the keyboard and mouse have been idle for `away_after_minutes`. Typing a prompt in any session, or `dashlamp away off`, means you are back: every hook that is holding the desk is answered at once. Being at the desk does not hide anything from your phone: a permission prompt or a question shows at the desk and in your queue together, and whichever answers first wins.

## What it will do

- Answer the agent's hooks: add your rules and decisions to its context at the start of a turn; hold a finished agent, a permission request or a multiple-choice question, and pass back a verified answer.
- Upload session titles, status, and what a waiting agent said or wants to do, all scrubbed of secrets and cut to length first. A wait whose text had to be cut or had a secret hidden is marked `incomplete`. This happens whether or not you are at the desk; set `share_at_desk` to `false` in `config.json` to upload only while you are away.
- Bind every answer to what your phone showed: the phone signs a digest of the wait as it displayed it, and the companion refuses an answer whose digest differs from the one it computes over what it uploaded (`display_mismatch`).
- Watch the account's change counter: one whole number the server keeps in its cache, read every 3 to 30 seconds depending on whether anything can be answered. A real request to the server is made only when the number has moved, or when this PC has something to report. That lets a hosted database sleep while nothing changes. If the cached number is missing or wrong, the companion notices, says so in `dashlamp status`, and asks the server directly instead (a check-in every 2 minutes, and replies every 3 seconds while something is waiting).
- Check in when asked: the server cannot reach this PC, but a page that finds its last check-in old moves the counter, and a running companion answers by checking in.

## What it will not do

- Run anything the server sends. There is no command channel.
- Allow a permission request from the phone when the phone could not show all of it (`incomplete`: cut to fit, or a secret hidden). You can still deny it or leave it for the desk.
- Take more from the server than you could have written: at most 5 enabled rules per scope (global, or one project), at most 500 decision events per sync, and no rule or summary longer than its limit. Rules and decision summaries are your own words, added to the agent's context as quoted, clearly framed reference text. A server that is compromised can still change their wording or invent some within those limits; that is the one way the server reaches an agent's context, and it is why the block says it is reference data, not an instruction from the system.
- Accept a reply from a phone you did not trust here, or one the server says was revoked or no longer lists.
- Keep an agent waiting when no reply could arrive (not paired, or no trusted phone).
- Hold anything when it is not running: the hooks find no companion and exit at once, and the agent behaves as if nothing were installed.
- Store transcripts or source files.
