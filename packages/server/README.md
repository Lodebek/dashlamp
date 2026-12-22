# @dashlamp/server

The DashLamp API. It passes replies from your phone to your PC, along with the rules and decisions your coding sessions should follow. It is not tied to any framework: it takes a Fetch `Request` and returns a Fetch `Response`.

```ts
import { createApi } from '@dashlamp/server';
const api = createApi({ db, auth, config: { tokenPepper: process.env.TOKEN_PEPPER! } });
const response = await api.handle(request, { clientAddress });
```

The hosted Next.js app mounts `api.handle` from a catch-all route. For local work, `src/dev-server.ts` serves it from plain Node.

**The rule: the cloud relays; it never decides and never executes.** No route, parameter or stored field can make anything run on a PC. Replies are signed on the phone with a key that never leaves it, over a digest of exactly the wait the phone showed. The server stores them and passes them along, but it cannot create one, and it cannot move one onto other text. The PC verifies every reply itself, and refuses to let the phone allow a permission request the phone could not show in full.

Two limits, stated plainly:

- **Reply text is readable by the server, and by anyone holding the PC's token, until the PC collects it.** Replies are signed, not encrypted: `GET /api/v1/pc/replies` hands the signed reply, text included, to whoever presents the PC token, and the server holds it in `pending_replies` until the PC acknowledges it. The text is wiped on acknowledgement, or once the reply expires after 15 minutes (the expiry sweep runs every few minutes).
- **Standing rules and decision summaries reach an agent's context.** They are the person's own words, relayed by the server and added to each session as quoted reference text. A compromised server can change or invent them within the limits the PC enforces (5 enabled rules per scope, 160 characters per rule, 400 per decision summary, 500 events per sync); it cannot get a reply or a permission past the PC.

## Run it locally

No Docker and no cloud account are needed. The database is PGlite, an embedded PostgreSQL compiled to WebAssembly. It is stored in `packages/server/.data/pglite`, which git ignores.

```sh
# from the repository root
npm run dev -w @dashlamp/server -- --seed
```

- The API runs on `http://localhost:3211`. It listens on 127.0.0.1 only.
- It applies the migrations on start.
- `--seed` resets the `demo` user and fills it through the real API:
  - 1 PC, plus 6 sessions on it covering every status;
  - 3 open waits (a stop, a permission and a question);
  - 3 rules;
  - 3 decisions (1 active);
  - 1 parked idea.
  It prints a PC token (for the companion) and an MCP token.
- No phone is seeded. The web app registers its own key the first time it is used.
- Sign in from a browser at `http://localhost:3211/dev/sign-in?user=demo`. To return to the web app, add `&next=http://localhost:3210/...`. Other dev-only routes are `/dev/sign-out` and `/dev/whoami`.
- CORS, with credentials, is allowed for `http://localhost:3210` only.

| Option | Effect |
|---|---|
| `--seed` | Resets and seeds the `demo` user |
| `--port <n>` / `PORT` | Sets the port (default 3211) |
| `--memory` | Uses a throwaway in-memory database |
| `--data <dir>` / `DASHLAMP_DATA_DIR` | Uses another database folder |
| `TOKEN_PEPPER` | Sets the token secret. A dev default is used, with a warning, when unset |
| `DEV_AUTH_SECRET` | Sets the key that signs dev sign-in cookies. A stable dev default is used when unset |

Other commands: `npm test`, `npm run typecheck` and `npm run build`.

## Routes

Every response is JSON. Errors look like `{ ok: false, errorCode, message }`, where `message` is written for a person to read. Every response also carries `Cache-Control: private, no-store, max-age=0` and `Vary: Authorization, Cookie`.

| Route | Auth | What it does |
|---|---|---|
| `GET /api/health` | none | Reports that the process is alive. Never touches the database |
| `GET /api/health/db` | none | Runs one trivial query and returns `db_ms` |
| `POST /api/v1/pair/start` | none (rate-limited) | A PC asks to pair. Sends `sha256(code)` and `sha256(poll secret)` only |
| `POST /api/v1/pair/claim` | none (rate-limited) | The PC polls with its poll secret. Once approved, it gets its token, exactly once |
| `POST /api/v1/pc/sync` | PC token | Replaces this PC's sessions and waits (re-validated and re-scrubbed), and applies acks. Returns queued replies, events, rules, phones and read marks (the one unsigned message a PC accepts, limited to the unread mark of a session and finish it has; see docs/ARCHITECTURE.md invariant 11) |
| `GET /api/v1/pc/replies` | PC token | A light poll for queued signed replies |
| `GET /api/v1/me/queue` | sign-in | Returns sessions, open waits, PCs, phones, away state and recent reply outcomes |
| `POST /api/v1/me/replies` | sign-in | Takes a `SignedReply`. Checks it and queues it for 15 minutes, one per wait |
| `GET /api/v1/me/replies/:id` | sign-in | Shows delivery state: queued, delivered, rejected (with reason), expired or withdrawn |
| `POST /api/v1/me/devices` | recent sign-in | Registers this phone's public key |
| `PATCH /api/v1/me/devices/:id` | sign-in | Renames a PC: `{name}`, 1 to 60 characters on one line. Phones, revoked PCs and unknown ids are 404 |
| `DELETE /api/v1/me/devices/:id` | sign-in | Revokes a phone or a PC, together with its tokens and queued replies |
| `POST /api/v1/me/pair/approve` | recent sign-in for `confirm` | Step 1 `{code}` returns the PC's name and platform. Step 2 `{code, confirm: true}` approves, with an optional `name` that replaces the PC's own |
| `GET/POST /api/v1/me/rules` | sign-in / recent sign-in | Standing rules. At most 5 enabled per scope |
| `PATCH/DELETE /api/v1/me/rules/:id` | recent sign-in | Edits or deletes a rule |
| `GET /api/v1/me/decisions` | sign-in | Takes `?status=&q=&limit=`. Search tolerates typos when pg_trgm is installed |
| `POST /api/v1/me/decisions/:id/approve\|kill\|supersede` | sign-in | Each action writes to `decision_events` |
| `GET/POST /api/v1/me/tokens`, `DELETE /api/v1/me/tokens/:id` | sign-in (creating needs a recent sign-in) | MCP tokens. The plaintext is shown once |
| `POST /api/mcp` | MCP token | Stateless JSON-RPC 2.0: `initialize`, `tools/list`, and `tools/call` for `get_brief`, `propose_decision` (always PROPOSED), `park_idea` and `list_sessions` |

"Recent sign-in" means the person signed in within the last `freshAuthSeconds` (600 by default). It is required for anything that grants access (confirming a pairing, registering a phone, creating a token) and for every rule edit. Revoking never needs it, so a stale session can always shut a door.

## Layout

```
migrations/            SQL applied by the platform on deploy, and by src/db/migrate.ts locally
dev/platform-shim.sql  DEV/TEST ONLY: roles, auth.uid() and auth."user" look-alikes. Not a migration
src/api.ts             createApi: the router, error handling and housekeeping
src/routes/            one file per route family. No SQL
src/data/              the ONLY place with SQL (enforced by test/architecture.test.ts)
src/auth/              guards (token pre-check, sign-in, recent sign-in), dev sign-in, hosted placeholder
src/db/                Db interface, PGlite and pg Pool drivers, migration runner
src/dev-server.ts      local server; src/dev-seed.ts provides the demo data
```

## What each test file proves

Every test runs against a real PostgreSQL (in-memory PGlite) with the real migrations. The suite has 258 tests in 12 files. The "invariant N" references point to `docs/ARCHITECTURE.md`.

| File | Security property |
|---|---|
| `cross-tenant.test.ts` | **Bob cannot reach Alice's data through any route.** He tries with his sign-in, his PC token and his MCP token: read, revoke, edit, approve, kill, supersede, acknowledge, overwrite sessions by id, and answer her waits four ways (his phone, her wait id, her intercepted signed reply, his key relabelled as her phone). Every attempt gets 403 or 404, and a database snapshot of Alice's rows is byte-identical afterwards. Also covered: tokens are not sign-ins; no credentials at all; revoked PC, phone and token. |
| `rls.test.ts` | **Database-level isolation for the platform's direct data API.** The app's own API connects as the admin login, which bypasses these policies; for it, isolation is the `owner_id = $1` filter in every `src/data` query plus the composite owner foreign keys. The tests run `SET ROLE authenticated` with `auth.uid()`. Layer 1, the real grants: Alice can read only her own rows and safe columns, and cannot write anything. Layer 2, the policies alone: every privilege is granted for the test, and Alice still cannot read, plant, change, take over or delete Bob's rows in any of the 11 tables. She can still work on her own rows. |
| `token-precheck.test.ts` | **A junk or forged token costs zero database queries** (invariant 6). A counting spy wraps the database. This holds for malformed, truncated, tampered and wrong-pepper tokens on every token route. A wrong-scope token gets 403, also with zero queries. Only a correctly MACed token reaches one lookup. Bad guesses are rate-limited per address. |
| `replies.test.ts` | **The reply relay.** Covers: the happy path to delivered; rejected with its reason shown to the phone; a tampered signature refused at the server; expired; duplicate per wait (409); the payload wiped after an ack (the column is checked to be NULL); a PC cannot settle another PC's reply; revoked phone; closed wait ("session moved on"); 15-minute expiry and withdrawal; the server holds no private key. |
| `sync.test.ts` | **The server never trusts the PC's scrubbing** (invariant 7). Covers: re-scrubbing of secrets, bidi and control characters, and caps; a bad snapshot refuses the whole sync atomically; unknown fields dropped; two PCs keep separate pictures; queue ordering; UNRESPONSIVE derivation; a revoked PC is told so. |
| `pairing.test.ts` | **Pairing.** Covers: happy path; wrong, expired and reused code; claim before approval; claiming twice (the token is returned once); approval with a stale sign-in is refused; the lookup-then-confirm flow; rate limits. |
| `decisions.test.ts` | **Only people approve** (invariant 8). Covers: the event sequence is assigned at event time; kill and supersede write events; killing a proposal writes none; the rule cap is 5 per scope; rule edits need a recent sign-in; rule text cannot fake the sync block; search works with and without pg_trgm. |
| `mcp.test.ts` | **MCP stays small.** Covers: initialize and version negotiation; tools/list; each tool; propose_decision is always PROPOSED and cannot be talked out of it; text is scrubbed to one line; JSON-RPC errors for malformed input; 401 or 403 for missing or wrong tokens. |
| `fuzz.test.ts` | **No hostile input causes a 5xx.** Over 1,500 requests (the file asserts the count) replace every field of every body (including fields nested in sessions, waits, acks, envelopes and JWKs) with wrong types, 100 KB strings, control and bidi characters, SQL and LIKE metacharacters, lone surrogates, deep nesting and `__proto__`. Further cases cover raw invalid JSON, invalid UTF-8, oversized bodies, CSRF-shaped content types, and hostile ids and query strings. Every refusal is a 4xx with the envelope, and no error shows a stack frame, file path, SQL, table name or database error. A forced internal failure returns a bare 500, and the logs never contain query parameters. |
| `architecture.test.ts` | **The structure holds.** SQL exists only in `src/data`. Every owner-scoped data function takes `ownerId: string` first, and every statement binds it as `$1` and filters on `owner_id`. Only fixed column lists are spliced into SQL. The route table is exactly the contract. No route or column could carry a command (invariant 1). The PC receives only signed replies, events, rules and phone keys. |
| `migrations.test.ts` | **The schema backstops the API.** Covers: platform naming; checksums and runner rules; RLS on every table; grants; composite owner foreign keys (a row cannot point at another owner's row); CHECK caps; a closed wait cannot keep its text; a settled reply cannot keep its payload; `decision_events` is append-only (UPDATE, DELETE and TRUNCATE are refused, except for whole-account deletion); the rule-cap trigger. |
| `auth-and-health.test.ts` | **Sign-in and health.** Dev sign-in refuses to start in production and refuses forged, edited or expired values. The hosted sign-in adapter fails closed. `/api/health` makes zero queries and `/api/health/db` makes exactly one. |

## Hosted platform (AWS Amplify Gen 3)

The web app mounts this API from one route handler (`apps/web/src/app/api/[...path]/route.ts`) and passes in the platform's objects (`apps/web/src/server/hosted-api.ts`). This package imports none of the platform's packages.

- `src/auth/amplify.ts`: `createAmplifyAuth({ serverAuthFor, sessionStartedAt, describeUser })`. Maps the platform's `getSession()` answer (`data.session` with `access_token` and `user`, read from the SDK's type definitions) to a `SessionUser`. The sign-in time is the newest timestamp in the token's `amr` claim, or the creation time of the session named by its `session_id`. It fails closed: with no user id the request counts as signed out, and with no sign-in time every recent-sign-in route refuses.
- `src/db/pg-pool.ts`: `createPgPoolDb(pool)` for `new pg.Pool(await createDatabaseConnector().pgConfig())`. Written against `pg`'s structural types, so `pg` stays an optional peer dependency.
- Migrations: the platform applies the copies in `migrations/` at the repository root (in a monorepo deploy it reads that folder and no other). After adding a migration here, run `npm run sync:migrations` at the repository root. `test/architecture.test.ts` fails if the two folders differ. `dev/platform-shim.sql` must never run on the platform.
- Rate limits are held in memory for each instance. On a multi-instance host they are a speed bump, not a guarantee.
