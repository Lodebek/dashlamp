# DashLamp

[![Tests](https://github.com/Lodebek/dashlamp/actions/workflows/tests.yml/badge.svg)](https://github.com/Lodebek/dashlamp/actions/workflows/tests.yml)

<p align="center">
  <img src="docs/images/hero.png" width="100%" alt="The DashLamp demo on a phone and a desktop: one session, Quarterly review deck, with a PDF the agent made shown as a preview card">
</p>

**Control your agentic IDEs from anywhere.**

Phone AI apps don't have your repos, your files, or your IDE. DashLamp turns your phone, laptop, or any browser into a live terminal to the AI agents running on your own computers—full conversation history, file previews, file drops, remote session start/end, and cryptographic verification on your machine before an agent ever sees a command.

**Supported agentic IDEs:** Visual Studio Code (Claude Code) and Google Antigravity, plus CLI sessions and browser chat status via the Chrome/Edge extension. Adapter infrastructure for additional IDEs (Cursor, Codex, Copilot) is in place in the codebase but not yet tested.

<div align="center">
<table>
  <tr>
    <td width="50%" align="center" valign="top"><img src="docs/images/queue-phone.png" width="300" alt="Phone list of sessions grouped as New results, Working and Idle"><br><sub>Every session, by state</sub></td>
    <td width="50%" align="center" valign="top"><img src="docs/images/conversation-phone.png" width="300" alt="A conversation on the phone with a PDF the agent made shown as a preview card"><br><sub>Read it and answer</sub></td>
  </tr>
</table>
</div>

<p align="center">
  <img src="docs/images/conversation-desktop.png" width="100%" alt="A conversation on a wide screen with the sidebar, a PDF preview card and the message box"><br>
  <sub>The same conversation, bigger</sub>
</p>

At your desk, [Amberlight](https://github.com/Lodebek/Amberlight) is a taskbar for your AI sessions. DashLamp puts the same sessions on every other screen you own.

DashLamp was built for the AWS "Amplify Your Ideas" contest, using the AWS Agent Toolkit's Amplify skill.

## How it works

- **A small program on your PC, plus hooks.** The coding agent's own hooks tell the program when a session stops, asks for permission or asks a question. Nothing types into windows.
- **A web app on AWS Amplify Gen 3**, with managed Postgres and hosted sign-in. The PC makes outbound HTTPS requests only.
- **A phone web app** you can install to the home screen, with notifications.
- **New session from any trusted device.** You choose at the PC which folders may be used (`dashlamp folders add <path>`; none until you do). On your phone you pick a folder, type or dictate the task and press **Sign and start**, and an ordinary Claude Code session opens in a minimized window on that PC. The app icon has a "New session" shortcut, and you can share text from another app into it.
- **Replies are signed on the phone and checked on the PC.** You choose which phones a PC trusts by comparing a short key fingerprint on both screens. Each reply is tied to one open question on one PC, expires quickly and cannot be reused.
- **Less leaves the PC.** Secrets the PC program recognizes are removed before upload, and your home folder path is removed from the text the service can read. Conversations are sealed on the PC so that only your trusted devices can read them. Your source files are not uploaded, with one exception: a picture or PDF a session made leaves the PC, sealed, only when one of your trusted devices has that conversation on screen (to show a preview, which you can turn off in Settings, or when you open it).
- **Standing rules and a decision log** reach your sessions as quoted reference text. An agent can propose a decision; only a person can approve it.

## Security

A reply is signed on your phone and checked on your PC. The cloud cannot run anything on your PC, and nobody holding the database, a PC token or an MCP token can forge a reply.

A device you trusted can start a session, only in a folder you offered at that PC. The start is signed on the device and checked on the PC, expires after five minutes, cannot be used twice, and carries no options for the program: only your words. A PC accepts at most 6 an hour and keeps at most 5 such sessions open.

A device you trusted can end a session that a device started. **End this session** closes that session's window on the computer; the conversation stays there. The request is signed on the device and checked on the PC. The PC ends only a process it launched itself for that session, after checking that it is still that process: it asks the window to close, forces it after five seconds, and touches nothing but that process and its children. It cannot end a session you started at the desk, and no request can name a process.

A device you trusted can also ask a PC to show its code in a window on the PC's screen, at most once every two minutes, so that you can compare the codes without typing a command.

A device you trusted can add files to a session that is listening or working, once you have confirmed on that device that the computer's code matches. Press **Add files** (or drag files onto the message box), write a note and press **Sign and send**. The files are sealed to your computer, so the service cannot read them; the computer checks the signature and every file before it writes anything, and writes only into `dashlamp-inbox` inside that session's folder. At most 10 MB a file, 25 MB and 20 files a send.

**The agent reads what is in the files you add, and a file can carry instructions written by whoever made it.** Add only files you would let it act on.

**Fingerprint or face unlock with a timeout, like a banking app** (Windows Hello on a Windows computer), turned on per device. The app then opens locked, locks again after 5 minutes without use (5, 10 or 15) and after 12 hours at most, and asks once more, in the same tap, before it allows a high-risk step (deleting files, erasing a disk, a force push, running a download, reading credentials), trusts a new device, confirms a computer's code, changes a rule or turns the lock off. The service refuses a locked device everything but the unlock, and your PC takes a reply, start, added file or end from that device only with proof of an unlock within the last 12 hours.

What it does: it stops someone who picks up your unlocked phone later, or opens the page later. What it does not do: it does not stop a tampered web app from acting while you have it unlocked, and it is not a second password: someone who knows yours can sign in on another browser and read, though your PC takes nothing from them. The 5 minutes are kept by the service and the page; the PC checks only the 12 hours. A PC learns that a lock is on from a statement signed on the device, which the service carries to it. The list of high-risk commands is a list of known shapes, so a command written another way is allowed like any other. The lock belongs to one address: a device locked on one copy of DashLamp is not locked on another. If your fingerprint or face stops working, sign in again, remove the device from the lock screen and pair it again at your computer.

That promise is deliberately narrow. Known limits:

- Until you turn the lock on, an unlocked, trusted device is enough to start a session or to reply.
- The words of a new session are sealed only from a device that has confirmed the computer's code. From any other device the service can read them until the PC collects them. The session runs with the permission settings that PC already uses.
- Starting a session needs Windows, or tmux on macOS and Linux.
- The service that relays replies also serves the web app. A tampered copy of the web app could use your phone's key while the page is open.
- The service cannot read sealed conversation pages. It can read session titles, the start of your latest message to a session, project folder names, browser tab titles, what a waiting session said or asked, reply text until the PC collects it, and your rules, decisions and parked ideas. It can delay, drop or reorder replies.
- Files a session made: the list of their names is sealed like a conversation page, and a file leaves the PC, sealed, only when one of your trusted devices has that conversation on screen (a preview of a picture or PDF up to 3 MB, at most three a visit, unless turned off in Settings; anything else when you open it). The PC signs conversation pages and the list, and a device checks that only after you have confirmed the computer's code on it; before then a compromised service could show a made-up page or list. The bytes of a file are not signed, so it could show a made-up preview even after.
- Confirming the computer's code shows that your device holds that computer's keys. It does not protect you from a tampered copy of the web app.
- Files you add: the service sees how many there are, their sizes, which session and when, never names or contents. Nothing scans them. They stay in the folder until you delete them. Secrets inside a picture or PDF are not removed. Two sessions working in one folder at once can each be shown the other's files. Only pictures and PDFs up to 10 MB open; other files are listed by name. The PC must be awake to send one.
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
| Antigravity hook (reply after stop only) | Supported (hook adapter built and tested; final live IDE bug fixes in progress) |
| Unlock on open, extra prompt for risky approvals | In verification: built and deployed, not yet tried on a real fingerprint reader |
| Public demo copy for visitors | Working: live, no sign-in |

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

Open `http://localhost:3210/demo` for the demonstration with a simulated PC. Open `http://localhost:3210/dev/sign-in?user=demo&next=http://localhost:3210/app` to sign in as the sample user (development only).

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

## License

See [LICENSE](LICENSE).

## About

Built by [John Van Straalen](https://www.linkedin.com/in/john-van-straalen-6b16b65/) at
[Lodebek Computer Services LLC](https://lodebek.com). Twenty-five years shipping software: two decades in QA,
product management since 2020, and AI delivery for paying clients since 2024.

Want a tool like this built for your team? Get in touch at [lodebek.com](https://lodebek.com) or browse more shipped work at [lodebek.com/work](https://lodebek.com/work/).
