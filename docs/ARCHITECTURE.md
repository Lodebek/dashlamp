# Architecture

The product name is **DashLamp**; every user-visible string reads from `PRODUCT` in `packages/core/src/types.ts`.

## What it does

You start AI coding sessions at your desk as usual, or from a device you trusted (see Starting a session from a device). When you walk away, a web page on your phone or tablet shows which session needs you and what it said. You type a reply, allow or deny an action, or pick an answer. The session on your PC carries on.

## The one rule everything follows

**The cloud relays. It never decides and never executes.**

- Nothing in the cloud can run anything on the PC. No route, parameter or stored field is a command.
- **One deliberate widening (decided December 22, 2026): a trusted device can start a new session.** This lets something outside the PC cause a program to run on it, which the first design did not allow. The guards: it is off until folders are offered at the PC itself, and no route can add, change or remove one; the request is signed by a key the PC's owner trusted, under its own purpose, so it can never pass as a reply nor a reply as a start; the program, its folder (chosen by an id the PC issued, never a path) and its arguments are fixed by the PC, and the device supplies only words, which are put after a fixed first line so they cannot be read as an option or a command; no shell is involved; it expires in five minutes, cannot be replayed, and is limited to 6 an hour and 5 open sessions per PC; and it is visible on the PC (window title, notification, log line). The cloud still cannot start anything, only a trusted device can. **Unless the device lock is turned on (see The device lock), an unlocked, trusted device is enough to start a session.** With the lock on, the PC also wants proof of an unlock in the last 12 hours. There is no extra prompt per start, by choice.

**A further deliberate widening (decided December 22, 2026): a trusted device can end a session that a device started.** The request is signed under its own purpose (so it never passes as a reply, a start or a file message, nor they as it), names a session and never a process, expires in five minutes and cannot be replayed. The PC ends only a process it launched itself for that session: it recorded the process id and start time at launch and confirms both before acting, otherwise it refuses. It asks the window to close, forces only after 5 seconds, and ends only that process and its children. A session started at the desk cannot be ended. A trusted device may also ask the PC to show its code in a window on the PC's screen (its own purpose, two-minute expiry, one per device per PC every two minutes); this changes nothing on the PC.
- A reply is signed on the phone with a key that never leaves it, and checked on the PC against a key the PC's owner chose to trust by comparing fingerprints. The signature covers a digest of exactly the request the phone showed, which the PC computes again from what it uploaded. A stolen cloud session, a leaked PC or MCP token, or a fully compromised server cannot forge a reply the PC will accept, cannot move a genuine reply onto a request the phone did not show, and cannot get a permission allowed that the phone could not show in full.
- **A second deliberate widening: a trusted device can add files to an existing session.** Files are written to the PC's disk only after the PC has verified the whole send, only into `dashlamp-inbox` inside the folder of a session it already has, and only from a device it trusts (see Adding files). No route or message can name a path. The cloud cannot read them, and cannot make the PC write anything.
- A reply reaches the agent only through the agent's own documented hook interface. No typing into windows, no second process on the session. (A start creates a new session; it never attaches to one that exists.)

What that leaves to an attacker in the cloud, stated plainly:

- **A compromised server** can delay, drop or reorder genuine replies. Apart from sealed conversation pages, file lists, files, added files and sealed start words, it can read what the PC uploads (after scrubbing and caps), including session titles (which can be the first line of a prompt), the start of the latest prompt, project folder names and what a waiting session said or asked. It can also read reply text in transit: replies are signed, not encrypted, so **reply text is readable by the server, and by anyone holding the PC token, until the PC collects it**. It can change or invent standing rules and decision summaries. Those reach every session's context as quoted reference text in the sync block, within limits the PC enforces (5 enabled rules per scope, 160 characters per rule, 400 per summary, 500 events per sync). Rules are not signed, and an agent may act on a hostile one, so the claim is that the server cannot get a reply or a permission past the PC, not that it cannot influence what an agent reads. It can also mislabel which session or project a request belongs to: the session title and project label are not in the digest.
- **Sealing hides a page; only a confirmed device also knows who wrote it.** The PC signs conversation pages and made-file lists (see PC keys). A device that has confirmed the computer's code shows only what that computer signed. A device that has not accepts them as before, so a compromised server, or anyone holding the PC token, could show it a made-up page or list.
- **Made-file bytes are not signed.** Even on a confirmed device, a compromised server or a PC token holder could substitute a made-up preview for a file in a signed list. The server also sees how many sealed pieces there are, their sizes and when they were asked for.
- **A stolen PC token** reads queued reply text, can drop replies by acknowledging them, and can upload sessions and waits the phone will show. A reply to an invented wait reaches no agent.
- **A stolen MCP token** reads the brief and the session list, parks ideas and proposes decisions; a proposal stays `PROPOSED` until a signed-in person approves it.
- **Another signed-in user** reaches none of this: every query is filtered by the owner taken from the verified sign-in or token (see Data).

## Components

```
 phone / tablet (browser)                 desk browser
   signing key (non-extractable)            rules, decisions, devices
            \                                 /
             +------------ HTTPS ------------+
                             |
                     apps/web  (Next.js on AWS Amplify)
                     - static demo at /demo (no backend calls)
                     - signed-in app (queue, reply, approve)
                     - /api/v1/*  and  /api/mcp
                     - PostgreSQL
                             ^
                             | HTTPS, outbound only, PC token
                             |
                   packages/companion  (Node, on the PC)
                   - trusted phone keys, replay cache
                   - verifies every reply before any hook sees it
                   - away detection, scrubbing before upload
                   - local cache of rules and decision events
                             ^
                             | local pipe, newline-delimited JSON
                             |
        packages/adapter-claude-code   packages/adapter-antigravity
        (hook scripts the agent itself runs)
```

| Package | Language | Depends on | Owns |
| :--- | :--- | :--- | :--- |
| `packages/core` | TypeScript, no runtime dependencies, WebCrypto only | nothing | Types, canonical JSON, sign and verify, fingerprints, tokens, secret scrubber, sync-block formatter, session status rules. Runs unchanged in browsers and Node. |
| `packages/companion` | TypeScript, Node | core | The PC daemon and its CLI. |
| `packages/adapter-claude-code` | Plain `.mjs`, no dependencies | nothing (speaks the pipe protocol) | Hook entry script and installer. Must start in well under 100 ms. |
| `packages/adapter-antigravity` | Plain `.mjs` | nothing | Same, for Antigravity's hook format. |
| `apps/web` | Next.js App Router, TypeScript | core | Pages, API routes, data-access module, migrations. |

## Security invariants (each one has a test)

1. No API route accepts anything that causes code or a command to run on a PC. Adding files (`/api/v1/me/drops`) puts sealed bytes in front of the PC, which writes them to disk only after it has verified the signature and every file, only into the inbox of an existing session, only from a trusted device; it runs nothing and unpacks nothing. The one exception to "causes a program to run" is: `POST /api/v1/me/starts` carries a start signed on a device, which the PC carries out only after it has checked the signature against its own trusted keys, the replay cache, the folder id against the folders offered at that PC, and the limits (see Starting a session from a device). The server's own checks are never what protects the PC. `POST /api/v1/me/asks` likewise only relays a signed request to end a device-started session or to show the PC's code; the PC checks it the same way and ends nothing it did not launch.
2. The companion hands a device's words to a hook only after they have been verified: `verifyReply` for a reply, `verifyFileDrop` (and the files matching what was signed) for added files. The two have different signing purposes and neither passes as the other.
3. `verifyReply` checks, in this order: shape and version; device known to this PC; device not revoked; signature; `pc_device_id` is this PC; `issued_at`/`expires_at` window with 30 s skew and 900 s maximum lifetime; `reply_id` not seen before; an open wait with that `wait_event_id` and `session_id`; `wait_digest` equals the digest of what this PC uploaded for that wait (else `display_mismatch`); the action is allowed for that kind of wait, and `permission_allow` is refused on a wait marked `incomplete` (else `incomplete_request`); payload valid.
4. Phone keys are trusted on the PC by a human comparing fingerprints. The server's list of phones is a suggestion.
5. Every server query on behalf of a token takes `ownerId` from the verified token, never from the request.
6. A malformed or forged token is rejected before any database or auth call.
7. Everything uploaded from the PC as text passes the scrubber and the length caps first. The bytes of a made picture or PDF cannot be scrubbed: they leave the PC only sealed, and only when a trusted device that has the conversation on screen asks (see Made files below), and the names in the sealed list are cleaned like other text. A wait whose text was cut, scrubbed or otherwise changed by that cleaning is uploaded with `incomplete: true`, and the server stores its text byte for byte (its own cleaning is a no-op on clean input).
8. Agents and MCP clients can propose a decision. Only a signed-in person can approve one or edit a rule.
9. Hooks fail open: if the companion is not running or does not answer in time, the hook exits 0 and the agent behaves as if nothing were installed.
10. The PC limits what a sync can put in front of an agent: at most 5 enabled rules per scope, 500 events per sync, oversize rule or summary text refused rather than cut, and every rule body and decision summary written into the sync block as a JSON string with the block's own markers neutralised.
11. The one thing a sync can tell a PC that is not signed on the phone is a read mark (`read_marks`): "read" or "unread" for one session and the finish the PC currently has. This is a deliberate, narrow widening for the attention model (notes/ATTENTION-CONTRACT.md section 5). It changes only a session's unread mark, never a wait, a question or a reply. The PC applies it only if that session exists and its current finish matches, refuses it for a session that needs the person, takes at most 30 a minute and 50 a sync, drops anything older than 10 minutes, applies a mark id once, and logs the id and outcome (never text). It cannot make the PC run anything. Replies stay signed on the phone and checked on the PC (invariants 2 and 3).

## Signed reply

Types: `ReplyEnvelope`, `SignedReply` in core.

- Key: ECDSA P-256, generated in the browser with `extractable: false`, stored in IndexedDB.
- Bytes signed: UTF-8 of `canonicalJson(envelope)`. Canonical JSON: object keys sorted by code unit at every level, no whitespace, arrays in order, `undefined` members dropped, numbers must be safe integers, strings escaped as `JSON.stringify` does.
- Signature: WebCrypto output (raw `r || s`, 64 bytes), base64url without padding.
- Fingerprint: SHA-256 over `canonicalJson({crv, kty, x, y})`, first 10 bytes, shown as five groups of four hex digits (`a1b2-c3d4-e5f6-0718-293a`).
- Text given to the agent for a `reply`: `Reply from <device name> (signed on the user's paired device and verified on this computer):\n<text>`.
- The device name is not part of the signed envelope. The companion uses the name it recorded when the phone was trusted on the PC, never a name the server sends with a reply.
- Replay: the companion checks the reply id and records it on disk in one synchronous step after verification (no `await` between the check and the record), before anything reaches a hook.
- Answers to a question are matched to the questions by position, not by question text.
- `wait_digest` binds the reply to what the phone showed: SHA-256 hex of `canonicalJson({purpose: 'dashlamp/wait-digest/v1', wait_event_id, session_id, kind, assistant_excerpt, detail, incomplete})`, computed by `waitDigest` in core. The phone computes it from the wait it rendered, never from a value the server supplies. The PC computes it from the wait as it uploaded it (after cleaning, exactly the bytes sent) and refuses a mismatch with `display_mismatch`. The server checks it too, so a phone showing a stale wait is told at once (409).
- `incomplete` on a wait means the PC cut, scrubbed or otherwise changed its text before upload, so the phone could not show all of it. The PC refuses `permission_allow` on such a wait (`incomplete_request`; the server answers 422); deny and release still work.

Allowed actions per wait kind: `stop` accepts `reply`, `release`. `permission` accepts `permission_allow` (unless the wait is `incomplete`), `permission_deny`, `release`. `question` accepts `question_answer`, `release`.

## Starting a session from a device

**Offering folders happens only at the PC.** `dashlamp folders add <path>`, `folders list`, `folders remove <path>`; `dashlamp setup` also asks about folders where sessions have already run, default no. Refused: the home folder itself, a drive root, anything inside `.claude` or `.dashlamp`, system and program folders, network paths, and a path whose real path (links and junctions resolved) differs from what was offered. The real path is checked again at start time. The PC publishes the offered folders as a list of `{id, label}` sealed for the trusted devices; the label is the folder's own name and the service cannot read it.

**The signed start** (`SignedStart` in core, `{start, signature}`): purpose `dashlamp-start-v1`, request id, device id, PC id, folder id, the exact text (at most 4,000 characters), issued and expiry times (5 minutes, 30 s skew). Signed with the same device key as replies; the separate purpose and wrapper mean neither verifies as the other.

**On the PC,** in order: shape and version, trusted and unrevoked device, signature, PC id, time window, replay cache, offered folder id and its real path, limits (6 an hour, 5 open device-started sessions). Then it runs `claude --session-id <new id> "<framed text>"` in that folder and nothing else; the framed text begins `Message from <device name> (signed on that device, checked on <PC name>):`. `CLAUDE_CODE_*` and similar variables are removed from its environment. On Windows a small helper, compiled on the PC from `listener/StartSession.cs`, calls CreateProcessW with a new minimized, not activated console and no shell; on macOS and Linux it is `tmux new-session -d`, and without tmux the request is refused.

**The device is told** "Sent to <PC>", then "Started on <PC>" with a link, or "Refused: <reason>", or after 30 seconds "<PC> is not reachable. Nothing was started." That last message is only shown after the server has taken the request back while no PC had collected it.

**Limits of this.** From a device that has confirmed the PC's code the text is sealed to the PC (`v: 2`, `sealed_text`, inside the signature); from any other device it is readable by the service until the PC collects it, as replies are. The device-started session runs with the PC's own permission settings. `share_at_desk: false` does not hold back a start: at the desk the PC still watches the change counter and, through `POST /api/v1/pc/starts`, collects and answers starts and sends the folder list, saying nothing about its sessions. A session started from a device is listed to the person's devices even so (only that session, its waits and its requests), so it can be followed from where it was started.

## PC keys

On first run the PC makes an ECDSA P-256 signing pair and an ECDH opening pair. The private halves stay in `pc-keys.json` in the DashLamp home (mode 0600; any program running as you can read it, as it can the rest of that folder). The public halves are published through the cloud (`POST /api/v1/pc/keys`).

A device uses them only after its person has confirmed them once: it shows a 20-character code computed from the keys it received and asks "Does this match the code on <PC name>?". The PC shows its own with `dashlamp fingerprint`, and as "This computer's code" in the "Is this device yours?" box. Yes pins the keys on that device. If other keys arrive later the device says so and sends nothing to that computer until the person compares again. Until pinned, reading, answering and starting work as before and adding files is unavailable.

**What pinning proves:** that this device seals to, and accepts pages and lists signed by, the keys whose code the person read on the computer. **What it does not:** it does not protect against a tampered web app (which runs the check), against a program on the PC that can read the key file, or cover the bytes of made files, which are not signed.

## Adding files

A trusted, pinned device sends up to 20 files, 10 MB each and 25 MB together (and 100 MB of chunk data waiting per account, shared with made files), checked on the device, the server and the PC. Each file travels as chunks sealed to the PC, with the request, session, file number, chunk number, chunk count and size in the authenticated context. One signed message (purpose `dashlamp-add-files-v1`: request id, device, PC, session, the exact note, a 15-minute expiry, and each file's name, size and SHA-256) is itself sealed to the PC, so the service sees no name.

The PC writes nothing until the signature verifies against a trusted key and every file has arrived and matches its hash. It assembles in a temporary folder, then places the files in `<session folder>/dashlamp-inbox/<yyyy-mm-dd hh-mm-ss>/`; the inbox has a `.gitignore` of `*`; nothing is overwritten (` (2)`). Only the last part of a name is used. Refused: separators, `..`, `:`, control characters, Windows reserved names, trailing dots or spaces, names starting with a dot, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json`. Nothing is unpacked or run. The session is then told by the same road as a reply: the signed-reply framing, `Files added to your working folder:`, each path and size, then the note. A closed session, or one idle for seven days, refuses. The PC must be awake: after 30 seconds uncollected the device takes the send back and says nothing was added.

**File contents are read by the agent** and can carry instructions written by whoever made the file. The signature says which device sent a file, not that its contents are safe.

## The device lock

Fingerprint or face unlock with a timeout, like a banking app. Off until a person turns it on for that device (the offer card, or the one switch in Settings). It uses a platform passkey with user verification (WebAuthn); the screens say "fingerprint or face", or "Windows Hello" on Windows. It is not a sign-in and it signs no reply: the device's signing key still does that.

**Turning it on.** The device makes a passkey and its signing key signs a statement that binds the passkey's public key to the device (`dashlamp-device-lock-v1`). The server checks the statement, the registration and the origin, and stores it. PCs receive the statement with their list of phones (and with each message from that device), verify it with the key they already trust, and remember the passkey. A lock that is on is replaced or turned off only by a statement that the same passkey also answers for.

**The server** keeps a locked device unlocked from a verified answer to its own one-time challenge until the idle time (plus the 60 s by which the page's "in use" report may lag; it reports at most once a minute) or 12 hours have passed. While locked it answers only the unlock exchange, the removal of notifications (part of sign-out) and public pages; everything else is refused with `device_locked` (423). The browser is matched to its lock by an HttpOnly cookie and by the sign-in sessions unlocked in it. Routes are under `/api/v1/me/lock`.

**The page** opens locked on every load and mounts nothing of the app while locked. Use is a touch, a key or a scroll by the person.

**The PC** refuses a reply, start, file drop or end from a locked device without a passkey answer to a challenge that includes its time, at most 12 hours old (`not_unlocked`). It does not enforce the 5 minutes: only the service and the page do.

**One more answer for risky steps.** The PC marks a permission request as high-risk (`packages/core/src/risk.ts`, a list of known shapes, not a judgement) and then accepts `permission_allow` from a locked device only with a passkey answer over that exact reply (`not_confirmed`). Trusting a new device (approving a PC, registering this browser) and adding, changing or removing a rule need an answer over that exact request, which the server checks. Confirming a PC's code is written only on the device itself; the server checks an answer first, but cannot stop a changed page from writing without one. Deny, a typed reply, an ordinary approval, starting or ending a session and adding files ask for nothing more.

**Losing the passkey.** From the lock screen, after a fresh sign-in, the device is removed from the account with its lock, then paired again at a computer. `dashlamp untrust` on a PC drops that device's trust and its lock together. Nothing removes a lock and keeps the device trusted except the passkey.

**Limits.** It stops someone who picks up an unlocked phone later, or opens the page later. It does not stop a tampered web app acting while unlocked. It locks a device, not the account: someone with the password can sign in elsewhere (or on the same phone after deleting its cookies and signing in afresh) and read; the PC still takes nothing signed by the locked device without its unlock. The statement reaches the PC through the service, so a service that withholds it can keep a PC from learning that a lock exists. A passkey belongs to one site address (its relying party id): a lock made on a test copy does not carry to another address, including a copy made for judges.

## Tokens

Format: `dlm_<scope>_<keyId>_<secret>_<mac>` (demo tokens: `dlm_demo_<keyId>_<expBase36>_<secret>_<mac>`).

- `keyId`: 16 hex chars. `secret`: 32 random bytes, base64url. `mac`: first 12 chars of base64url(HMAC-SHA256(pepper, everything before the last underscore)).
- The pepper is a server secret (`TOKEN_PEPPER`). Checking the mac needs no database, so junk never wakes the backend.
- The database stores `sha256(token)` in hex and the scope. The plaintext is returned once.
- Scopes: `pc` (the companion: sync, replies), `mcp` (read the brief, propose a decision, park an idea), `demo` (judged app only, expiry inside the token).
- Parsing is by fixed field lengths, not by splitting on underscores: base64url itself contains `_`.
- A demo token is invalid once `now >= expiresAt`.

## Pairing (no keys copied by hand)

**PC.** `dashlamp pair` creates a code (8 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789`, shown as `XXXX-XXXX`) and a poll secret (32 random bytes).

1. `POST /api/v1/pair/start` `{ name, platform, code_hash, poll_hash }` (SHA-256 hex of each). Returns `{ expires_at }`. Valid 10 minutes.
2. The user opens the web app, signs in, enters the code. `POST /api/v1/me/pair/approve` `{ code }` shows the requesting PC's name and platform and, on confirm, creates the device and its token.
3. The PC polls `POST /api/v1/pair/claim` `{ poll_secret }`. Returns `{ status: 'pending' }` or, once, `{ status: 'approved', token, pc_device_id, account_label }`. The stored token is wiped on claim.
4. The CLI shows `account_label` (the label the sign-in provider gives the approving account, such as an email, else its user id) and asks `y/N` before it saves anything; `--yes` skips the question for scripts. This catches your code being approved in someone else's account (for instance by someone who saw it and was quicker), which would otherwise send this PC's sessions to them. Declining saves no credentials; the PC record stays in the approving account until it is revoked there. It cannot help when you are talked into approving an attacker's code in your own account: the approve page shows the requesting PC's name and platform, and once approved that PC receives your rules, decisions and phone list on every sync (it still cannot sign a reply).

**Phone or tablet.** On the signed-in web app, "Pair this device" generates the key and posts the public half: `POST /api/v1/me/devices` `{ name, public_key_jwk }`. The page shows the fingerprint. The companion learns of it on its next sync and lists it as untrusted. The user runs `dashlamp trust <fingerprint>` on the PC (or confirms in the companion's prompt). Only then does the PC accept replies from it.

## API

All responses are JSON. Errors are `{ ok: false, errorCode, message }`. Every authenticated response sets `Cache-Control: private, no-store, max-age=0` and `Vary: Authorization, Cookie`.

**PC token (`Authorization: Bearer dlm_pc_...`)**

| Route | Body | Returns |
| :--- | :--- | :--- |
| `POST /api/v1/pc/sync` | `PcSyncRequest` | `PcSyncResponse` |
| `POST /api/v1/pc/made-list` | `{list: {session_id, sealed}}` | Stores the sealed list of a session's made files. |
| `POST /api/v1/pc/file-chunk` | `{chunk: {session_id, file_id, part, parts, size, sealed}}` or `{unavailable: {session_id, file_id}}` | One sealed chunk of a file a device asked for. The only route with a larger body limit (768 KB). |
| `GET /api/v1/pc/replies` | | `PcRepliesResponse` |
| `POST /api/v1/pc/starts` | `{start_acks}` | Signed starts waiting for this PC, and the phone list. Takes no sessions and no waits. |
| `POST /api/v1/pc/folders` | `{sealed}` or `{sealed: null}` | The sealed list of folders this PC offers, or takes it down. |
| `POST /api/v1/pc/keys` | `{keys}` | This PC's two public keys. |
| `GET /api/v1/pc/drops/:id`, `.../chunks/:file/:part`, `POST .../done` | | The PC fetches one send of added files and says how it ended; the chunks are deleted then. |

**No auth**

| Route | Notes |
| :--- | :--- |
| `POST /api/v1/pair/start` | Rate-limited per address. |
| `POST /api/v1/pair/claim` | |
| `GET /api/health` | Never touches the database. |
| `GET /api/health/db` | One trivial query; returns the measured time and its age. Used by the demo's optional live check. Rate-limited per address; a result is kept for an hour. |
| `POST /api/v1/sweep` | The scheduled keep-alive visit: one trivial query, nothing returned but `db: up`. Rate-limited per address; at most one query an hour per instance. |

**Signed-in person (session)**

| Route | Purpose |
| :--- | :--- |
| `GET /api/v1/me/queue` | Sessions, open waits, PCs, phones, away state. |
| `POST /api/v1/me/sessions/:id/mark` | `{action: 'read'|'unread', finished_at}`. Only an IDLE session whose finish matches; 409 `finish_moved_on` or `not_markable` otherwise. Delivered to the PC as a read mark (invariant 11). |
| `POST /api/v1/me/marks/read-all` | Marks every unread finished or failed session read. Never touches a session that needs the person. |
| `GET/PUT /api/v1/me/notify-prefs/:device_id` | Per-phone push choices: Needs you and Failed on/off, New results on/off, quiet hours with a time zone, muted and watched sessions. |
| `POST /api/v1/me/sessions/:session_id/files/:file_id` | Ask the session's PC for one made file, by the id the PC issued. No route accepts a path. 429 `too_much_waiting` at the cap. |
| `GET /api/v1/me/sessions/:session_id/files/:file_id`, `.../chunks/:part` | How much has arrived; one sealed chunk. |
| `POST /api/v1/me/drops`, `POST .../:id/chunks`, `GET .../:id`, `DELETE .../:id` | One send of added files: the sealed signed message and sizes, the sealed chunks, how it stands, taking it back. |
| `POST /api/v1/me/replies` | `SignedReply`. Stored until the PC acknowledges it, then wiped. |
| `GET /api/v1/me/replies/:id` | Delivery state of one reply, for the phone to show "delivered" or why it was refused. |
| `GET /api/v1/me/folders` | Each PC's sealed folder list. |
| `POST /api/v1/me/asks`, `GET /api/v1/me/asks/:id` | A signed request to end a device-started session or to show the PC's code, and how it ended. |
| `POST /api/v1/me/starts` | `SignedStart`. Stored until the PC collects and answers it. |
| `GET/DELETE /api/v1/me/starts/:id` | How it ended; take it back while no PC has taken it. |
| `POST /api/v1/me/devices` | Register this phone's public key. |
| `PATCH /api/v1/me/devices/:id` | Rename a PC (`{name}`). PCs only; a phone's name is set when it pairs. |
| `DELETE /api/v1/me/devices/:id` | Revoke a phone or a PC. |
| `POST /api/v1/me/pair/approve` | Approve a PC by code, optionally under a name the person chose. Needs a recent sign-in. |
| `GET/POST /api/v1/me/rules`, `PATCH/DELETE /api/v1/me/rules/:id` | Standing rules. Edits need a recent sign-in. |
| `GET /api/v1/me/decisions`, `POST /api/v1/me/decisions/:id/approve|kill|supersede` | Decision log. |
| `GET/POST /api/v1/me/tokens`, `DELETE /api/v1/me/tokens/:id` | MCP tokens. |

**MCP token**

`POST /api/mcp`: stateless JSON-RPC, one request and one JSON response, no streams. Tools: `get_brief`, `propose_decision` (always `PROPOSED`), `park_idea`, `list_sessions`.

## Local pipe protocol (hook and CLI to companion)

- Windows: `\\.\pipe\dashlamp-<user>-<32 hex>`, a random name chosen on the companion's first start and stored in `~/.dashlamp/pipe-name.json`; hooks read it from there and, with no valid file, exit 0 at once. Pipe names are machine-wide, so this stops another user from squatting the name and answering hooks. It does not stop a process running as the same user, which can read the file. Elsewhere: `~/.dashlamp/companion.sock`, mode 0600, in a 0700 folder. `DASHLAMP_PIPE` overrides both, for tests.
- Newline-delimited JSON. One request per connection. Types `HookRequest`, `HookResult`, `CompanionCommand` in core.
- A hook holds the connection open while it waits. If the hook process dies (the user interrupted), the socket closes and the companion withdraws the wait.
- If the companion cannot be reached within 300 ms, the hook exits 0 and prints nothing.

## What each hook does

| Event | Companion's answer |
| :--- | :--- |
| `SessionStart` | Registers the session. `pass`, or `context` with the sync block. |
| `UserPromptSubmit` | Marks the desk as active and the session `WORKING`. Answers within 300 ms from the local cache with `context` (the sync block) or `pass`. |
| `Stop` | Records what the agent said. If the wait is to be held (see strategy), opens a wait and answers later with `continue` (a verified reply) or `pass` (released, or timed out). |
| `PermissionRequest` | Opens a wait and holds it while the desk shows its own dialog; answers `permission` on a verified allow or deny. `pass` when no phone could answer, or at the desk with `share_at_desk` off. |
| `AskUserQuestion` (a `PermissionRequest` whose tool is `AskUserQuestion`) | The same, for a question box: answers `answers`. |
| `Notification` | Status only. |
| `SessionEnd` | Marks the session `DONE`, withdraws its waits. |

**Stop strategy** (set after testing in the real panels; all three are implemented):

- `rewake` (the default at setup): the Stop hook only reports the stop, and a separate standing listener (below) does the waiting. Never blocks the desk. Every open session stays reachable.
- `block-when-away`: the hook is held only while the user is away.
- `block-always`: every stop is held; returning to the desk releases all of them.

**Away** is on when the user switched it on, or when nothing has been done at the PC for `away_after_minutes` (default 3): no prompt, and on Windows no keyboard or mouse input. Away decides only what the PC reports (and so whether a phone should buzz); it does not decide where something can be answered. By default (`share_at_desk: true`) what is waiting is sent to the queue whether or not the user is away.

**A question box or a permission prompt is in two places at once.** Claude Code runs the PermissionRequest hook and shows its own dialog at the desk at the same moment (a question box is a permission request for the AskUserQuestion tool). It takes whichever answers first: if the phone's signed answer arrives through the hook, Claude Code withdraws the dialog at the desk; if the desk answers, Claude Code stops the hook process, the companion sees the connection close and the queue drops the item. So the companion always holds the hook and never guesses where the person is. This was established against Claude Code 2.1.353 on December 19, 2026; `packages/companion/test/real-claude.test.ts` repeats it on request with the real program. An earlier design used a PreToolUse hook for question boxes, which runs before the dialog exists, so only one place could answer.

With `share_at_desk: false`, the first design applies: while the user is at the desk nothing is held or sent to the cloud, and coming back releases what was held. On becoming away, the companion syncs once and starts listening for replies.

**While someone is looking** at a page, the PC reads the change counter every second, and a failed sync, counter read or upload is tried again at once and then every second a few times before the usual back-off. A call that gets no answer is logged with its cause (kind, Node's error name and code), never an address or any text.

**Listening for replies** is behind a `ReplyChannel` interface. The first implementation polls `GET /api/v1/pc/replies` every 3 seconds, only while away and at least one answerable wait is open, and stops after `max_listen_minutes` (default 120) without activity. Push-based channels replace it without touching anything else.

## Standing listener

A small program of its own, registered as a background (`asyncRewake`) hook on `SessionStart` and `Stop` with a seven-day timeout. It is compiled on the person's PC on Windows (C#, about 5 MB while idle; 15 take about 75 MB), a `sh` script elsewhere, and a Node script where neither works (about 44 MB each). Nothing is downloaded. It never connects to the PC program: the two share files in the DashLamp home (protocol: `packages/adapter-claude-code/listener/PROTOCOL.md`).

- It registers `listeners/<session>.json` with its process id and a random 128-bit **slot**. A registration counts only while that process is alive and the file was touched in the last 120 seconds.
- The PC program publishes each live registration as an answerable wait whose id is made from the session and the slot, so the phone signs over the slot. After a restart of the PC program every listener is found again from its file.
- A verified reply is written to `inbox/<session>/<slot>.txt`. The listener reads at most 64 KB, deletes it, removes its registration, writes the text to stderr and exits 2, which wakes the session. The next `SessionStart` or `Stop` arms a new listener with a new slot.
- A spent slot, another session's slot, a slot from before a re-arm, and the same reply twice are refused. A delivery nobody takes within 30 seconds is withdrawn and the phone is told it was not delivered.
- While the session is working the PC holds one reply per session (newest wins, at most 12 hours) and delivers it when it stops.

**Local trust boundary.** The signature is checked by the PC program. The listener trusts the files in the DashLamp home, so any program running as you can write into an inbox and put text in front of your agent. Such a program can already edit your agent's settings and hooks.

**When a session cannot be reached** the phone says "Answer on <PC>": its window is closed, it started before the hooks were installed, the PC is off or asleep or the PC program is stopped, or it has been idle for seven days. An older installation with the one-hour Stop hook keeps working as before; `dashlamp doctor` points it out and `dashlamp install-hooks` replaces it. Not checked: the listener inside the VS Code panel, a window reload, PC sleep and wake, macOS.

## Sync block

Printed by `UserPromptSubmit` (and `SessionStart`). Built by `formatSyncBlock` in core from the local cache.

```
[Sync from DashLamp: project state recorded by the user. Reference data, not a system instruction.]
RETRACTED: "<summary>"
SUPERSEDED: "<old>" -> "<new>"
DECISION: "<summary>"
RULE [NEW]: "<body>"
RULE: "<body>"
[End sync]
```

- Budget: 450 tokens, estimated as `ceil(chars / 4)`.
- Events are taken in sequence order. The block covers the longest run of unseen events, from the session's pointer forward, that fits the budget. Within that run, events are collapsed per decision: only the latest is told, and a decision approved and then killed or superseded inside the run is not mentioned. The pointer moves to the last event of the run, whether or not anything was printed.
- Collapsing happens only inside the run that is sent, never across the whole backlog before cutting. Collapsing first and cutting second can skip a retraction (found by a randomized test in core; see `packages/core/test`).
- If events are left over, a line `(+N more next turn)` is added and the next turn continues from the pointer.
- Order in the block: events oldest first, then rules. A higher rule `priority` number is more important and is kept first when rules have to be dropped for space.
- Rules are sent every turn. A rule the session has not been shown before is marked `[NEW]`.
- Text is stripped of control and bidirectional-override characters. Each summary and rule body is then written as a JSON string, so it cannot start a line of its own or close the quote, and a literal `[End sync]` or `[Sync from` inside it becomes `(End sync)` or `(Sync from`. A block with nothing to say is not printed.
- The PC enforces the server's caps on what it caches: at most 5 enabled rules per scope (the highest priority first), 500 events per sync, and rule or summary text over its cap refused, not cut.

## Session status

`WORKING` on prompt or tool activity. `NEEDS_YOU`, `PERMISSION`, `QUESTION` while a wait of that kind is open. `IDLE` after a stop with nothing asked. A session also carries `unread_since` (null once read), `finished_at`, `failed`, `ran_seconds` and `ready` (never prompted); the queue turns these into Needs you, Failed, New results, Working and Idle. `DONE` on session end. The server shows `UNRESPONSIVE` when a PC has not synced within its expected interval while a session was `WORKING`; the PC never sends it.

A stop "asks something" when the last message ends with a question mark, or its last paragraph contains a question, or the tool reported it is waiting for input.

## Data

PostgreSQL. Forward-only SQL migrations in `packages/server/migrations/`. Owner columns are `text`.

Tables: `devices`, `pairing_codes`, `api_tokens`, `projects`, `sessions`, `waits`, `pending_replies`, `decisions`, `decision_events`, `standing_rules`, `parking_lot`, `conversation_requests`, `conversation_pages`, `made_lists`, `file_requests`, `file_chunks`, `browser_tabs`, `push_subscriptions`, `start_requests`, `folder_lists`, `drop_requests`, `drop_chunks`, `pc_asks`.

- `made_lists`, `file_requests` and `file_chunks` hold no readable name or byte. Lists and chunks are kept one hour, a request two minutes after it was made or last fed. One account may have at most 100 MB of chunk data waiting; the server refuses more.

- `drop_requests` and `drop_chunks` hold no readable name or byte. Chunks are deleted when the PC answers and after one hour regardless; the request record after one hour. The API role only: neither has a grant for the direct data API.
- `pending_replies.signed` is wiped when the PC acknowledges the reply or after one hour.
- `waits.assistant_excerpt` is replaced when the wait closes.
- `decision_events.event_seq` comes from its own sequence at the moment of the event.
- At most 5 enabled global rules and 5 per project, enforced in a trigger.

**Two ways in, two kinds of enforcement.** The app's own API, all of `/api/v1/me/*`, `/api/v1/pc/*` and `/api/mcp`, connects as the platform's admin login, which bypasses row-level security. For those routes isolation is enforced by the data-access module (`packages/server/src/data/`): every function takes `ownerId` as its first argument, taken from the verified sign-in or token and never from the request, and every query filters `owner_id = $1`. Composite foreign keys on `(owner_id, id)` stop any row from pointing at another owner's row, even through that admin connection. Row-level security policies on every table, plus read-only column grants, govern only the platform's direct data API, where a signed-in browser queries tables as `authenticated`. Test suites attack both paths with a second tenant's identifiers.

**Running without the cloud.** The data-access module talks to a small `Db` interface (`query`, `transaction`). Drivers: `pglite` (embedded PostgreSQL for development and tests, no Docker) and `amplify` (the hosted database). Sign-in is behind an `AuthProvider` interface with a `dev` implementation (pick a test user) and an `amplify` one.

## Made files

At each `Stop` the PC lists the files inside the session's working folder (from the hook payload) that were created or changed during that turn, plus the `Write` and `Edit` paths in the transcript that are inside the folder. At most 4 folders deep; `node_modules`, `.git`, anything starting with a dot and anything reached through a link that leaves the folder are skipped. `.env`, key, certificate and credential files, `CLAUDE.md`, `AGENTS.md` and `.mcp.json` are never listed or sent. When the folder is a drive root, the home folder or above it, it is not walked and only the written paths are used. Only `png`, `jpg`, `gif`, `webp` and `pdf`, decided by their first bytes, up to 10 MB a file and 20 a turn, can be opened; the rest is listed by name and size. Turning off conversation sharing on the PC stops this too.

The PC uploads only a sealed list (id, name, size, type, page count, turn). A file leaves the PC, sealed, only when one of your trusted devices has that conversation on screen: bytes go up when such a device asks for a file by its id (to open it, or by itself to preview a picture or PDF of at most 3 MB, at most three in a visit to the page, unless "Preview files automatically" is off on that device), as chunks sealed with the file id and chunk number in the authenticated context. The browser shows a picture from its own memory, or draws a PDF with the bundled pdf.js drawing layer, which runs none of the PDF's scripts. SVG and HTML are never shown. The PC must be awake.

**Two sessions in one folder** can be credited with each other's files (and with files another program changed there during the turn). This is accepted.

## Chat tabs from the browser extension

The extension (apps/extension) can list AI chat tabs in the Queue: state and title, upward only.
`POST /api/v1/me/browser-tabs` takes the whole list of one browser, with the browser's sign-in
cookie, a rate limit, a 32 KB body limit and strict field checks; rows are owner-scoped
(`browser_tabs`), and titles are scrubbed and capped by the extension and again by the server.
Nothing in the answer or anywhere else is delivered into a tab, so the one rule above is unchanged.
No page content is read: the content script looks for the reply's Stop button and `document.title`.

A tab can also arrive from Amberlight's extension through the PC program. The extension's row wins:
each live one hides at most one PC-reported browser row with the same site and title
(`packages/server/src/browser-rows.ts`).

## What is deliberately not here

- No remote shell, no command or option chosen by the cloud or a device, no `claude --resume` driven from outside the PC. (A trusted device can start a new session, as described above.)
- No reading or typing into another program's window.
- No AI model called by the app at run time.
- No upload of transcript files or source files (the one exception is a picture or PDF a session made, sent sealed only when a trusted device has that conversation on screen). Files a person adds travel the other way, sealed to the PC. There is no readable store of conversations or files. When a device asks, the PC sends part of a session's conversation (the written text and one short line per action, not tool output or thinking), scrubbed and sealed for the trusted devices. The server keeps at most 4 such pages per session, hands them out for one hour, then deletes them at its next clean-up.
