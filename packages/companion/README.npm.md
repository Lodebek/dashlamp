# dashlamp

Answer the AI coding sessions at your desk from your phone.

This package is the part that runs on your PC. It tells your DashLamp site which Claude Code sessions are waiting for you, and when you answer from your phone it checks the answer and hands it to the session that asked.

## Set it up

You need Node.js 22 or newer and a DashLamp site you can sign in to.

```
npx dashlamp setup --server https://your-dashlamp-site
```

Setup has four steps. It says what each one changes and asks before doing it:

1. **Pair this PC.** It prints a short code. You type the code into your DashLamp site, and the PC shows which account approved it before it accepts.
2. **Add hooks to Claude Code.** Entries are added to `~/.claude/settings.json`. The file is backed up first and your own hooks are kept. Sessions you start after this report to DashLamp.
3. **Run in the background.** No window stays open.
4. **Start at sign-in.** One entry under your own Windows startup apps, visible in Task Manager.

Then open your DashLamp site on your phone and press **Pair this device**. A box opens on the PC asking "Is this device yours?" and shows a code. Press Yes if it matches the code on the phone.

## What it puts on your PC

Everything is in one folder, `~/.dashlamp`:

- `app/`: a copy of this program. The hooks and the startup entry point here, so they keep working after npm clears its cache.
- `credentials.json`: this PC's token for your DashLamp site.
- `trusted-phones.json`: the phones you said Yes to.
- `companion.log`: ids and outcomes. Never the text of a reply, a prompt, a token or a key.

## How an answer is checked

A reply is signed on your phone and checked on your PC. The site in the middle carries it but cannot run anything on your PC, and a reply that was not signed by a phone you approved on this PC is refused.

The site can read the text of questions and replies: it has to show them to you.

## Everyday commands

```
dashlamp status          what is waiting, and whether the PC is paired and connected
dashlamp doctor          checks the whole setup and says what is wrong
dashlamp phones          the phones this PC knows, and which are trusted
dashlamp stop            stop the background program
dashlamp start --detach  start it again
dashlamp help            every command
```

## Remove it

```
dashlamp uninstall-hooks   takes DashLamp's entries out of Claude Code's settings (yours stay)
dashlamp autostart off     removes the startup entry
dashlamp stop
```

Then delete the `~/.dashlamp` folder, and remove the PC under Devices on your DashLamp site.

## Where it has been tested

Windows 11 with Claude Code, in the terminal and in the VS Code panel. The code has paths for macOS and Linux, but they have not been run there; start at sign-in is Windows only.

MIT licence.
