# DashLamp

[![Tests](https://github.com/Lodebek/dashlamp/actions/workflows/tests.yml/badge.svg)](https://github.com/Lodebek/dashlamp/actions/workflows/tests.yml)

**See and answer your AI coding sessions from your phone. Your PC keeps running them.**

You start coding sessions at your desk as usual. When you walk away, a web app on your phone shows which session needs you and what it said. You type a reply, allow or deny an action, or pick an answer, and the session on your PC carries on.

Live demo: **[URL to be added]**

DashLamp was built for the AWS "Amplify Your Ideas" contest, using the AWS Agent Toolkit's Amplify skill.

## How it works

- **A small program on your PC, plus hooks.** The coding agent's own hooks tell the program when a session stops, asks for permission or asks a question. Nothing types into windows.
- **A web app on AWS Amplify Gen 3**, with managed Postgres and hosted sign-in. The PC makes outbound HTTPS requests only.
- **A phone web app** you can install to the home screen, with notifications.
- **Replies are signed on the phone and checked on the PC.** You choose which phones a PC trusts by comparing a short key fingerprint on both screens. Each reply is tied to one open question on one PC, expires quickly and cannot be reused.
- **Less leaves the PC.** Secrets and your home folder path are removed before upload. Conversations are sealed on the PC so that only your trusted devices can read them.
- **Standing rules and a decision log** reach your sessions as quoted reference text. An agent can propose a decision; only a person can approve it.

## Security

A reply is signed on your phone and checked on your PC. The cloud cannot run anything on your PC, and nobody holding the database, a PC token or an MCP token can forge a reply.

That promise is deliberately narrow. Known limits:

- The service that relays replies also serves the web app. A tampered copy of the web app could use your phone's key while the page is open.
- The service can read session titles, what a waiting session said or asked, and reply text until the PC collects it. It can delay, drop or reorder replies.
- Standing rules and decision summaries are not signed, so a compromised service could change their wording.
- Your PC must be awake with the program running.

The full design, including what an attacker in the cloud could still do, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Status

Early software, not released.

| Part | State |
| :--- | :--- |
| Signing, verification, secret scrubbing | Working |
| PC program and Claude Code hooks | Working |
| Web app hosted on AWS Amplify, with real sign-in | Working on a private test copy |
| Installed phone app, reading conversations, answering a question | Working |
| Phone notifications | Working for test notifications on a real phone |
| Session states: Needs you, Failed, New results, Working, Idle | Working |
| Standing listener (sessions stay answerable from the phone for days, survive PC-program restarts; the phone can message an idle session) | Working, in verification: built and deployed, not yet verified by the owner in the VS Code panel |
| Toolbar light for Chrome and Edge | In progress: built, not yet in the stores |
| `dashlamp` package on npm | In progress: it can be built, not yet published |
| Antigravity hook (reply after stop only) | In progress: not yet run in Antigravity itself |
| Unlock on open, extra prompt for risky approvals | Planned |
| Public demo copy for visitors | Planned |

## Optional: Amberlight

[Amberlight](https://github.com/Lodebek/Amberlight) is a separate open-source Windows app by the same author. If it is running, DashLamp can also read session state from it, so sessions without DashLamp's hooks still appear (view only). DashLamp works without it.

## Quick start for developers

Needs Node 22 or later.

```bash
npm install
npm run build

# terminal 1: the API on an embedded database, with sample data
npm run dev:api

# terminal 2: the web app on http://localhost:3210
npm run dev:web
```

Open `http://localhost:3210` for the guided demo. Open `http://localhost:3210/dev/sign-in?user=demo&next=http://localhost:3210/app` to sign in as the sample user (development only).

To connect a real PC and a real Claude Code session, run these from the repository root:

```bash
node packages/companion/dist/cli.js pair --server http://localhost:3210
node packages/companion/dist/cli.js install-hooks    # edits ~/.claude/settings.json, after a backup
node packages/companion/dist/cli.js start            # keep this window open
node packages/companion/dist/cli.js trust <fingerprint shown on your phone>
node packages/companion/dist/cli.js away on
```

`node packages/companion/dist/cli.js help` lists every command. To try it without touching your real settings, see [packages/companion/README.md](packages/companion/README.md).

### Tests

```bash
npm test
npm run typecheck
npm test -w @dashlamp/extension
npm run e2e -w @dashlamp/e2e
```

The end-to-end run needs a finished build, Google Chrome, ports 3210 and 3211 free, and a signed-in Claude Code. It makes real model calls.

## Repository layout

| Path | What it is |
| :--- | :--- |
| `packages/core` | Types and security primitives. No runtime dependencies; runs in browsers and Node. |
| `packages/companion` | The PC program and the `dashlamp` command. |
| `packages/adapter-claude-code` | Hook script, installer and listener for Claude Code. |
| `packages/adapter-antigravity` | Hook script and installer for Antigravity. |
| `packages/server` | The API as one framework-free request handler, plus its migrations. |
| `packages/e2e` | End-to-end tests: both ends at once. |
| `apps/web` | The phone app and the public demo (Next.js). |
| `apps/extension` | The toolbar light for Chrome and Edge. |
| `migrations` | Copies of the server migrations, where the hosting platform reads them. Never edit an applied one. |
| `docs/ARCHITECTURE.md` | Security rules, message formats and routes. |

## Licence

See [LICENSE](LICENSE).
