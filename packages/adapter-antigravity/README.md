# @dashlamp/adapter-antigravity

The hook script Google Antigravity runs, and the installer for its `hooks.json`.

What a phone can do here: answer an agent that stopped. The reply makes it carry on.

- `hook.mjs`: `node hook.mjs <SessionStart|Stop> [--max-wait <seconds>]`. On a verified reply it prints `{"decision":"continue","reason":"<reply>"}`; otherwise nothing, exit 0. Node built-ins only; fails open like the Claude Code hook.
- `sidecar.mjs`: the app-only reply road, below.
- `install.mjs`: adds one named entry, `"dashlamp"`, to a hooks file (default `~/.gemini/config/hooks.json`), with SessionStart (10 s) and Stop (3600 s). Backup first, malformed files refused, uninstall removes only that entry (and its wrapper files, below). Normally used through `dashlamp install-hooks --antigravity [--hooks-file <path>]`.

## How the command is written on Windows

Antigravity runs hook commands through `cmd.exe`, but its docs do not say how it calls `cmd.exe`. Tried with the real `cmd.exe` on Windows 11 (December 20, 2026):

| Stored command | `cmd /d /s /c "<cmd>"` (Node `shell: true`) | `cmd /c <cmd>` (passed as is) | Go `exec.Command("cmd","/c",cmd)` |
| :--- | :--- | :--- | :--- |
| Old form: `"C:/Program Files/nodejs/node.exe" "<hook>" "Stop" ...` | works | **breaks** (`'C:/Program' is not recognized`) | **breaks** |
| Wrapper path, bare (no space or special character in it) | works | works | works |
| Wrapper path in one pair of quotes (path has a space) | works | works | **breaks** |

So the installer writes one small `.cmd` file per event and stores only its path:

- The wrappers sit beside the hook script. In the installed program that is `<state folder>\app\hooks\` (normally `C:\Users\<you>\.dashlamp\app\hooks\`), your own folder; from the repository it is this package's folder (ignored by `.gitignore`). Names: `dashlamp-antigravity-<event>-<8 hex>.cmd`, the hex taken from the hooks file's path, so a test's hooks file and your real one never share or delete each other's wrappers.
- Each wrapper runs `"<absolute Node path>" "%~dp0<hook script>" <event> [--max-wait 3580] --dashlamp-hook`. The hook is named relative to the wrapper (`%~dp0`), so its folder can hold any letters. Delayed expansion is switched off and `%` in Node's path is written `%%` (both tried: without them a path with `!` or `%` breaks).
- Refused, with nothing written: a Node path outside plain ASCII (cmd reads `.cmd` files in the console code page; tried, the path is not found), and a wrapper folder holding `" % ! & < > ( ) @ ^ |` (no stored form survives every way of calling cmd). Install Node somewhere like `C:\Program Files\nodejs` if this happens.
- stdin (the payload), stdout (the JSON) and the exit code pass through `cmd.exe` and the wrapper unchanged (tried). Nothing from the agent is ever put on a command line.
- Installing twice changes nothing. Installing after the hook script moved removes the old wrappers. `dashlamp doctor` reports an entry in the old form, or with a missing wrapper, as not installed; run `dashlamp install-hooks --antigravity` again to fix it.
- If you move or upgrade Node to a new path, run the installer again (the wrapper names Node by its absolute path, never a bare `node`, which Windows would look up in the agent's folder first).

macOS and Linux: one command line with every part single-quoted, as before.

## What the phone is offered

The companion decides, from the Stop payload (`packages/companion/src/normalize.ts`, `daemon.ts`):

- `fullyIdle: false` (background commands or tasks still running): not offered. The stop is shown read-only.
- `terminationReason: "MAX_FORCED_INVOCATIONS"` (Antigravity ended the loop at its own cap on hook continuations): not offered; a phone `continue` would fight that cap.
- `terminationReason: "USER_CANCELED"`: you stopped it at the desk; not offered, and counts as being back at the desk.
- `continuationActive: true` (this turn was already continued by a Stop hook): offered like any other stop, so a conversation can go on from the phone. The docs warn Stop hooks to check this field to avoid endless loops; DashLamp cannot loop by itself, because it answers `continue` only with a new reply signed on the phone for that very stop, each reply is accepted once, and a stop nobody answers ends with no output when the wait runs out (`packages/companion/test/antigravity.test.ts`).
- Otherwise the usual rules: held for the phone when you are away (or with `block-always`), recorded read-only at the desk.

## The sidecar: answering without holding the stop (Antigravity app only)

`sidecar.mjs` is a background process the app starts (antigravity.google/docs/sidecars). The PC program writes a verified reply to `<state folder>/antigravity-sidecar/inbox/<conversation>/`, and the sidecar runs `agentapi send-message`. While its heartbeat is live, an app conversation's stop is not held and it can be messaged when idle. With no live sidecar, a failed send, or an IDE or CLI conversation, the Stop hook works as described above. `install-hooks --antigravity` writes `sidecars/dashlamp/sidecar.json` beside the hooks file and enables it in `config.json`.

Not yet run inside Antigravity: that the app starts it on Windows, that it may message conversations it did not create, how the message shows in the window, and that the `.bat` it ships for `agentapi` has the shape community reports give (a quoted `.exe`, fixed words, `%*`; the sidecar runs that `.exe` itself, never through `cmd`).

## What names a session and fills its conversation

The docs list no conversation title and no response text. The companion reads both from the file the payload's `transcriptPath` names, and only when it is `<home>/.gemini/.../brain/<conversationId>/.system_generated/logs/*.jsonl` (`packages/companion/src/antigravity-transcript.ts`). Its format is not documented; the reader follows what was observed on a real install and skips anything else.

- Title: the first line of the conversation's first `USER_INPUT`.
- Last message: the last `PLANNER_RESPONSE` since the latest `USER_INPUT`, sent with the stop as Claude Code's is (scrubbed, capped).
- Conversation: `USER_INPUT` and `PLANNER_RESPONSE` turns, tool steps as one short line each; sent only sealed. `thinking` and tool output are never read out.

If the file cannot be read, `lastUserInput` names the session and each Stop adds it as one turn of the person's.

## Payload shape capture

Each hook call appends one line to `<state folder>/debug/antigravity-payload-shapes.jsonl`: the event, the payload's key names, and each value's type and length. Never a value. At most 200 lines and 64 KB, oldest dropped; nothing if the state folder does not exist; any failure is ignored.

## Confirmed by the docs (antigravity.google/docs/hooks, read December 20, 2026)

- Global file `~/.gemini/config/hooks.json` for the app, CLI and IDE; named entries with `enabled` and event keys; handlers `{type: "command", command, timeout}` with `timeout` in seconds (default 30).
- Event names `SessionStart` and `Stop`, camelCase payload. Stop fields: `executionNum`, `terminationReason` (`NO_TOOL_CALL`, `MAX_INVOCATIONS`, `MAX_FORCED_INVOCATIONS`, `MAX_TOKEN_BUDGET_EXCEEDED`, `ERROR`, `USER_CANCELED`, `TERMINAL_STEP_TYPE`, `TERMINAL_CUSTOM_HOOK`, `INJECTED_RESPONSE`), `error`, `fullyIdle` (required), `continuationActive`; common fields `conversationId`, `workspacePaths`, `transcriptPath`, `artifactDirectoryPath`, `modelName`, `lastUserInput`, `hookEventName`, `cwd`.
- `{"decision":"continue","reason":"..."}` re-enters the loop, `reason` added as a system message; any other value lets the agent stop.
- Fail open: a non-zero exit, a timeout or bad JSON is logged and ignored.
- Commands run through `cmd.exe` on Windows.

## Still unverified (nothing here has run inside Antigravity yet)

- Which way Antigravity calls `cmd.exe`. The stored form works for the two common ways in every case, and for Go's default quoting only when the wrapper path has no space (true for a home folder like `C:\Users\you`).
- That `continue` works in each surface (IDE side panel, app, CLI).
- The Windows path of the global file (the docs give `~/.gemini/config/hooks.json` without a Windows note).
- The largest `timeout` Antigravity allows (3600 s is written; the docs give only the default), and how many continuations `MAX_FORCED_INVOCATIONS` allows.
- Whether a background command that never ends (a dev server the agent started) keeps `fullyIdle` false at every stop. If so, those stops are never offered to the phone.
- Whether Antigravity sends another Stop when background work finishes.
- If Antigravity calls `cmd.exe` without `/d` and your `cmd` AutoRun setting prints text, that text would come before the JSON.

## Not built

- Allow or deny from the phone. The docs now list a PreToolUse hook that can answer `allow`, `auto_approve`, `deny`, `ask`, `force_ask` and `deny_unless_prior_grant`, but it fires on every tool call, not only when a permission prompt would show, and there is no "waiting for permission" event. Holding it for a phone would stall every call, so it is not registered.
- Typing in Antigravity as "back at the desk". A UserPromptSubmit event is listed for app v2.39.0 in the version notes only; it is not registered. A prompt in Claude Code, or `dashlamp away off`, ends away mode.
- The sync block at session start. SessionStart's `injectSteps` (for example `{"injectSteps":[{"systemMessage":{"systemMessage":"..."}}]}`) is now documented, so this could be added; the hook prints nothing at SessionStart for now.
- Workspace hook files (`.agents/hooks.json`): only the global file is written.
