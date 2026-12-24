# @dashlamp/adapter-claude-code

The hook script Claude Code runs, and the installer that registers it.

- `hook.mjs`: `node hook.mjs <Event> [--mode block|rewake] [--max-wait <seconds>]`. Reads the hook payload from stdin, asks the DashLamp companion over its local pipe, and prints exactly what Claude Code expects. Node built-ins only.
- `install.mjs`: `installHooks({ settingsFile, strategy })`, `uninstallHooks({ settingsFile })`, `hooksStatus({ settingsFile })`. Normally used through `dashlamp install-hooks`.

## What it prints

| Event | Companion's answer | Output |
| :--- | :--- | :--- |
| `SessionStart`, `UserPromptSubmit` | `context` | `{"hookSpecificOutput":{"hookEventName":"<event>","additionalContext":"<sync block>"}}` |
| `Stop` (blocking) | `continue` | `{"decision":"block","reason":"<verified reply>"}` |
| `Stop` (`--mode rewake`, registered with `asyncRewake`) | `continue` | reply on stderr, exit code 2 |
| `PermissionRequest` | `permission` | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` or `deny` with `message` |
| `PermissionRequest` for the `AskUserQuestion` tool (a question box) | `answers` | `decision.behavior: "allow"` with `decision.updatedInput` = the original input plus `answers` |
| anything | `pass` | nothing, exit 0 |

**Runs with nobody at them are left alone.** `claude -p`, piped input and SDK programs that start
Claude by themselves report nothing, are not listed, are never held and get no listener, so they finish
as they would without DashLamp. The signal is `CLAUDE_CODE_SESSION_ATTENDED=0`, which Claude Code gives
its hooks (`1` in a terminal or an editor panel). A long-lived stream-JSON session started by a program
looks the same; set `DASHLAMP_CONNECT=1` in its environment to have its questions and permission
requests reach your phone. It still gets no standing listener, so it cannot be sent a message while
idle. A one-shot started from inside such a session inherits the variable, so set it only on hosts
that need it.

It fails open: if the companion is not running (300 ms to connect), does not answer in time, or answers something that does not fit the event, the hook prints nothing and exits 0. It never prints partial JSON.

## What the installer does

- Merges into the settings file you name; keeps everything else; writes `<file>.dashlamp-backup-<time>` first; refuses a file that is not valid JSON without writing.
- Uses the exec form (`"command": "<absolute path of the Node that ran the installer>", "args": [...]`), which needs no shell. `--shell-form` in the CLI writes the same command as one string with every part quoted instead, and refuses a path holding `"`, `%`, `$`, a backtick or a line break on Windows.
- Never writes a bare `node`: a bare name is looked up each time the hook runs, on Windows starting in the agent's current folder, so a `node.exe` planted in a repository would run on every hook. If you move or upgrade Node to a new path, run the installer again.
- Marks its entries with the argument `--dashlamp-hook`, so uninstall removes only them. Installing twice changes nothing.
- Timeouts: PermissionRequest 3600 s (the hook gives up at 3580 s, the companion at 3540 s); SessionStart and UserPromptSubmit 10 s; SessionEnd 5 s; Notification 10 s, async. With the `rewake` strategy, the standing listener (`listener/PROTOCOL.md`) is added to SessionStart and Stop with a 604800 s timeout, and the Stop hook itself only reports the stop. The other strategies keep the 3600 s Stop hook.

## Verified and not

Proven on Claude Code 2.1.353 (headless, `-p`): Stop `decision: "block"` continuation, `last_assistant_message`, PermissionRequest allow and deny. Documented but **not yet tried on this machine**: `additionalContext` from UserPromptSubmit, the exec form with `args`, `asyncRewake` waking an idle session, and all of it inside the VS Code panel. Tried with the real program on December 19, 2026 (`packages/companion/test/real-claude.test.ts`, run on request): Claude Code asks its host and starts the PermissionRequest hook at the same moment, for permission prompts and for question boxes; the hook's answer withdraws the host's dialog; the host's answer stops the hook.
