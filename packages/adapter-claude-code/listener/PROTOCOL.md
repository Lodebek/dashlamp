# Listener file protocol (version 1)

One tiny program per open session waits for a delivery from the PC program. They share only files in
the DashLamp home (`DASHLAMP_HOME`, default `~/.dashlamp`), created private to the user.

- `listeners/<session>.json`  `{"pid":N,"start":"...","slot":"<32 hex>","at":<unix s>}`. Written under a
  temporary name and renamed into place. The listener touches it at least every 30 s. A registration is
  LIVE when its process exists and the file was written within 120 s (a reused process id cannot fake a
  heartbeat). `start` is informational.
- `inbox/<session>/<slot>.txt`  a delivery: UTF-8, at most 65536 bytes, written by the PC program under
  a temporary name and renamed into place.
- `<session>` is 1 to 64 characters of `0-9 a-f A-F -`; anything else is refused by every implementation
  before it reaches a file name. `<slot>` is 32 lowercase hex characters made by the listener.

A run with nobody at it gets no listener: every implementation exits 0 at once, before reading stdin,
when `CLAUDE_CODE_SESSION_ATTENDED` is `0`, or is unset and `CLAUDE_CODE_ENTRYPOINT` starts with
`sdk-`. Claude Code waits for a SessionStart listener before a print-mode run does anything, so a
listener that waited there would hang the run for seven days. `DASHLAMP_CONNECT` does not change this.

Listener: reads the hook JSON from stdin (`session_id`), validates it, exits 0 if the home is missing or a
live registration of another process exists; otherwise registers a fresh slot and checks once a second:
home gone or registration replaced by another slot -> exit 0; delivery present -> read it (up to 64 KB),
delete it, remove its registration, write the bytes to stderr, exit 2.

Implementations: `Listener.cs` (Windows, compiled by csc.exe at install time), `listener.sh` (macOS,
Linux), `listener.mjs` (Node, anywhere). One conformance suite, `test/listener.conformance.test.mjs`.
