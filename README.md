<p align="center">
  <img src="./public/inkstone-logo.svg" width="112" height="112" alt="Inkstone project logo" />
</p>

<h1 align="center">Inkstone</h1>

<p align="center">
  A self-hosted Markdown notebook for writing, organizing, syncing, and backing up personal knowledge.
</p>

<p align="center">
  <a href="./README_ZH.md">中文</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a> ·
  <a href="./LICENSE">AGPL-3.0-only</a> ·
  <a href="https://inkstone-demo.pages.dev/">Demo</a>
</p>

## About

Inkstone is a browser-based notebook that runs on Cloudflare Workers. Notes always remain plain Markdown text; on top of that foundation, the application provides focused writing, live preview, lexical and optional semantic search, bidirectional links, offline editing, multi-device synchronization, private AI access, public sharing, and off-site backups.

It is a complete self-hosted application. The deployer retains control of the database, attachments, and runtime environment.

Every new account automatically receives two standard starter notes, one in Chinese and one in English. The browser-only demo reuses the same note content; refreshing the page restores these two starter notes instead of loading a separate set of demo data.

## Demo

The hosted demo at [inkstone-demo.pages.dev](https://inkstone-demo.pages.dev/) runs entirely in the browser and resets on refresh. Sign in with:

| Field | Value |
| --- | --- |
| Username | `admin` |
| Password | `password` |

`npm run dev:demo` starts the same browser-only build locally and pre-fills these credentials.

## Features

| Area | Included |
| --- | --- |
| Writing | CodeMirror 6 editor, independently editable note titles, **two-note editor groups**, per-group editor/split/preview layouts, synchronized scrolling, outline, **focus mode**, **typewriter mode**, **autosave**, and **version history** |
| Markdown | GFM tables and task lists, footnotes, Obsidian-style comments, WikiLinks, embeds, block IDs, callouts, details blocks, tabs, **math**, **Mermaid diagrams**, **PrismJS syntax highlighting**, and **Front Matter** |
| Organization | Nested folders with drag-and-drop ordering, inline tags, favorites, pinning, archive, trash, **wiki links**, backlinks, block references, note embeds, and a relationship graph |
| Search | D1 FTS5 **full-text search** with Chinese indexing, filters, recent notes, command-palette navigation, and optional private **semantic/hybrid search** powered by Workers AI |
| **MCP** | Private remote MCP, OAuth 2.1 with PKCE, revocable `ink_...` API keys, standard `search`/`fetch`, bounded reads, revision-safe writes, separate trash permission, and per-account grant management |
| Reliability | Installable PWA, offline app launch, browser-side cache, **offline write queue and optimistic concurrency control**, immediate local mutations with rollback, stale-sync protection, conflict copies, realtime notifications, and elected-tab polling fallback |
| Email | Owner-only mailbox after the to-do app: nested folders and tags, threads, read-state filters and search with saved searches, sidebar contacts and groups with custom icons, stars, pins and related mail, a 30-day trash, batch actions, snooze, scheduled send with undo, rules, blocked senders, templates, signatures, vacation replies, a focused inbox, a Markdown composer that reuses the notebook's formatting toolbar, inline images, attachments through the shared attachment hub, an email-aware assistant that can inspect and change every part of the mailbox (sending, scheduling, and permanent deletion wait for one approval), an in-place mailbox manager with settings, rules, templates and statistics as overlays, resizable sidebar and list panes, and opt-in MCP email tools |
| Sharing | Public note links with optional access passwords and expiration dates |
| Portability | JSON and ZIP exports, directly readable **Markdown**, attachment export, and **manual or scheduled WebDAV/S3 backups** |
| Interface | **Desktop and mobile layouts**, **dark/light themes**, accent colors, Simplified Chinese, English, and owner-only update notifications |
| Queries | **Dataview** `dataview` / `dataviewjs` blocks with DQL and inline fields, and **Tasks** `tasks` blocks that query every checkbox in the vault, group and sort the results, and tick or edit them from the list |
| Templates | A **Templater engine** that runs `<% … %>` inside a QuickJS sandbox, the `tp.*` modules, user scripts, dynamic `<%+ … %>` commands in preview, per-template hotkeys, folder and pattern triggers, startup templates, an in-app syntax reference, and a shared gallery with its own read-only posture |

### Offline capability boundary

The app shell, cached note bodies and the offline queue keep working without a network:

- **Available offline:** open cached notes; create notes as local drafts; edit note bodies and titles (queued per note and replayed by revision); change pin, favorite, archive state and folder assignment for existing notes (merged into one queued metadata patch); pin notes for offline reading; switch local preferences such as the inbox folder.
- **Requires a connection:** folder and tag creation, rename, move or deletion; note deletion, permanent deletion, restore and empty trash; version history and share links; note locking; publishing; attachments; email; search index refreshes; AI features; MCP; backups and all account settings.

Queued writes replay automatically when the connection returns. If the server revision moved ahead, body edits and metadata patches are retried against the newer revision; a conflicting body edit is kept as a copy while the server version stays in place.

## Template engine

A template is code. `<% … %>` runs in QuickJS WebAssembly inside a module worker under a time and memory
budget, and every note it reads, writes or creates, every prompt it asks and every address it reaches goes
back through the page's one capability check.

````markdown
---
title: <% tp.file.title %>
day: <% tp.date.now("YYYY-MM-DD") %>
---

<%*
const steps = ['write the goal down', 'split it into three']
tR += steps.map((one, i) => `- [ ] ${i + 1}. ${one}`).join('\n')
%>
````

Three choices are deliberate rather than incidental:

- A template from the shared gallery does not run where it stands. The default asks you to add it to your
  own library first, which is the step where you read it; letting it run directly is a setting you confirm,
  and even then a gallery body runs read-only — it may read the note it is applied to and nothing else.
- Publishing a body that runs code asks you to acknowledge that it does, because you are the only person
  who can say what it will do on somebody else's device.
- Highlighting, hotkeys, startup templates and user scripts are switched on **per device** and never travel
  with the account, so signing in on another machine cannot start running code there.

## Task queries

A `tasks` fence asks the same question of every checkbox in the vault, and the answer is live: ticking
a row writes the note it came from.

````markdown
```tasks
not done
due before 2026-11-01
group by folder
sort by urgency
hide edit button
```
````

**Fields are written after the description**, in one fixed order — id, depends on, priority, recurrence,
on completion, created, start, scheduled, due, cancelled, done — and a line that puts them anywhere else
is still read, then rewritten in that order. The same order is what lets a tick change one field without
reshuffling its neighbours.

Each field has one symbol, and Inkstone reads every spelling it has ever accepted while writing only the
one you chose in **Settings → Queries → completion marker**:

| Field | Written as | Also read as |
| --- | --- | --- |
| Priority | `🔺` `⏫` `🔼` `🔽` `⏬` | none, and `[priority:: high]` |
| Created | `➕` | `✕`, `[created:: …]` |
| Start | `🛫` | `[start:: …]` |
| Scheduled | `⏳` | `⌛` `🕐`, `[scheduled:: …]` |
| Due | `📅` | `📆` `🗓`, `[due:: …]` |
| Cancelled | `❌` | `[cancelled:: …]` |
| Done | `✅` | `[done:: …]` |
| Recurrence | `🔁 every week` | `[repeat:: …]` |
| On completion | `🏁 keep` / `🏁 delete` | `[onCompletion:: …]` |
| Id / depends on | `🆔 abc` `⛔ def` | `[id:: …]` `[dependsOn:: …]` |

A `#task` word that **Settings → Tasks → global filter** names is what makes a checkbox count as a task
at all; a block that should see every box says `ignore global query`. Ticking a recurring task retires
this occurrence and writes the next one, stamped with the dates the rule produced.

## Data storage

| Component | Purpose |
| --- | --- |
| Cloudflare D1 | Accounts, notes, folders, tags, settings, versions, shares, lexical indexes, per-account AI embeddings, and background indexing queues |
| Cloudflare R2 or Workers KV | Attachment and uploaded-avatar binaries through the `FILES` or `FILES_KV` binding |
| Workers KV `OAUTH_KV` | OAuth client registrations, authorization codes, access and refresh tokens, and grants; note bodies are not stored here |
| Workers AI `AI` binding | Optional embedding generation for semantic search; unavailable deployments continue to use lexical search |
| QuickJS (WebAssembly) | The interpreter behind the assistant's `code_execute` tool, bundled with the Worker and compiled at deploy time; it has no bindings, no network, no timers and no imports, and is stopped at a deadline the app enforces |
| Browser IndexedDB | Local cache and pending offline writes |
| Email D1 tables | Mailbox accounts, automatic-draft jobs, and attachment metadata (`email_*`) |
| `EmailMailbox` Durable Object | One SQLite mailbox per account: folders, messages, threads, inbound claims, and idempotent send operations |
| Cloudflare Email Routing / Email Service | Inbound delivery to the Worker and the optional `EMAIL` send binding; the mailbox is owner-only |
| `SyncHub` Durable Object | Realtime change notifications between active clients |
| `CredentialVault` Durable Object | Isolated storage for the key used to encrypt backup credentials |
| WebDAV or S3 storage | User-configured off-site backups |

## Deployment

1. Fork the Inkstone repository to your GitHub account.
2. Open [Cloudflare Workers & Pages](https://dash.cloudflare.com/?to=/:account/workers-and-pages/create).
3. Select **Continue with GitHub**, then choose your forked repository.
4. For R2 mode, set the build command to `npm run build` and the deploy command to `npm run deploy`.
   - To use KV mode, change the build command to `npm run build:kv` and the deploy command to
     `npm run deploy:kv`. KV mode deploys a separate Worker named `inkstone-kv`; if you switch
     an existing deployment to it, re-attach your custom domain and routes to that Worker.
5. Create the D1 database (and, for KV mode, the KV namespace) in your account and put their
   ids in `[[d1_databases]] binding = "DB" ... database_id = "<id>"` and
   `[[kv_namespaces]] ... id = "<id>"` in the matching tracked config — `wrangler.toml` for
   R2 mode, `wrangler.kv.toml` for KV mode. The deployed config under `dist/` is rewritten on
   every build, so the tracked file is the only place the ids survive. Check the result with
   `npm run deploy:check` before deploying.
6. Before you open the generated Workers URL, decide who may claim the instance. A fresh
   deployment has no accounts, so the first registration becomes the owner. On any URL that is
   reachable from the internet — including the free `*.workers.dev` address you get until you
   attach a domain — set the bootstrap secret first:

   ```bash
   npx wrangler secret put SETUP_TOKEN   # at least 16 characters
   npx wrangler secret put DO_AUTH_KEY   # optional: guards the two Durable Objects
   ```

   Then register, and the console asks for the setup token. See `SECURITY.md` for the rest of
   the deployment notes, and keep a backup before updating any self-hosted instance.

7. Web Push stays off until the deployment has its own key pair. Generate one and store both halves as
   secrets — they do not belong in `wrangler.toml`, and the private half never leaves the Worker:

   ```bash
   npx wrangler secret put VAPID_PUBLIC_KEY    # base64url of an uncompressed P-256 point (65 bytes)
   npx wrangler secret put VAPID_PRIVATE_KEY   # the private JWK: {"kty":"EC","crv":"P-256","d":…,"x":…,"y":…}
   npx wrangler secret put VAPID_SUBJECT       # optional: mailto: or https: contact for the push service
   ```

   One command prints both halves of a fresh pair, which you then paste into the two prompts above:

   ```bash
   node --input-type=module -e 'const k=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign"]);const j=await crypto.subtle.exportKey("jwk",k.privateKey);const r=new Uint8Array(await crypto.subtle.exportKey("raw",k.publicKey));console.log("VAPID_PUBLIC_KEY="+Buffer.from(r).toString("base64url"));console.log(`VAPID_PRIVATE_KEY=${JSON.stringify({kty:j.kty,crv:j.crv,d:j.d,x:j.x,y:j.y})}`)'
   ```

   With either of the first two unset, the push endpoints report that the server has no push keys;
   nothing is sent and nothing is pretended. The devices readers subscribe are kept out of every export
   and backup, because a subscription is the ability to notify that machine.

8. The email app stays hidden until the deployment has a mailbox domain. Enable Email Routing
   for that domain, point its catch-all or a dedicated address at this Worker, and set the plain
   variables `MAIL_DOMAIN` (required), `EMAIL_DOMAINS` (optional allow-list), and
   `EMAIL_ADDRESSES` (optional fixed addresses) in the tracked Wrangler config. The same domains can be
   added without touching Wrangler from the email app's Deployment & sending page, which the empty
   mailbox screen links to before the first mailbox exists. The routing target
   must be the Worker deployed from this project — the `name` in `wrangler.toml`, `inkstone` by
   default; routing to another email Worker means this app never receives the message. Outbound mail
   uses the `[[send_email]]` binding unless it is removed, in which case the API answers that sending
   is unavailable instead of pretending a message left. Only the owner can open the mailbox or call
   its API. In KV mode there is no R2 bucket, so email attachments are reported as unavailable
   while text mail still works.
9. Email is private by default: automatic drafts are on per mailbox and send the incoming message
   to the AI provider configured for the assistant (turn the switch off in the mailbox settings);
   the assistant sees an email only while the context chip is attached; MCP access to email is off
   until the owner enables it in MCP settings, and sending through MCP always needs explicit
   confirmation. The mail assistant can organize and change mailbox data directly; sending,
   scheduling, and permanent deletion are proposed for one approval first. Remote images in received
   mail load by default, which tells the sender the message was opened.

Existing databases are upgraded automatically on startup with idempotent schema changes. Keep a current backup before updating any self-hosted deployment. When a newer stable Inkstone release is available, the owner receives a focused reminder without interrupting regular members.

## Exports and backups

- JSON export preserves legacy structured notebook data for re-import.
- ZIP export and remote backups use the same verified Markdown snapshot format, including readable notes, archived and trashed notes, attachments, and a completion marker.
- Remote backup targets support WebDAV and S3-compatible storage, with duplicate attachment content stored only once inside each snapshot.
- Large backups can be restored by selecting the backup folder, without loading one complete archive into memory.
- Multiple targets can be configured and run manually or on a schedule.
- Email accounts travel in their own archive inside a snapshot, with bodies, folders, flags, and attachment metadata; attachment bytes are excluded by default and can be included per backup target. A single mailbox can be exported from its settings page.
- Login passwords, active sessions, share passwords, and backup-service credentials are not included in exports.

## Development and verification

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the local Worker and client |
| `npm run dev:kv` | Start locally with the KV attachment configuration |
| `npm run dev:demo` | Start the reset-on-refresh browser-only demo |
| `npm run typecheck` | Run TypeScript project checks |
| `npm run test:unit` | Run the Vitest unit test suite |
| `npm run i18n:check` | Verify parity between the English and Chinese locale resources |
| `npm run comments:check` | Enforce the source-comment policy |
| `npm run file-size:check` | Enforce the source-file size budget and hard line ceiling |
| `npm run build` | Type-check and create a production build |
| `npm run deploy:kv` | Build and deploy with `wrangler.kv.toml` |
| `npm run deploy:demo` | Build and deploy the static browser-only demo |
| `npm run test:e2e` | Exercise the API against a running disposable local instance |
| `npm run fixture:blog-e2e -- ...` | Repair the public-blog e2e fixture's missing render snapshot |

The end-to-end script creates, changes, and deletes data at `http://localhost:7712`. Run it only against a fresh local state dedicated to testing.

### Source file size budget

Hand-written TypeScript and TSX files under `src/` use an **800-line soft budget** and a **1,200-line hard ceiling**. `npm run file-size:check` (part of `npm run gates`) fails when a checked file exceeds 1,200 lines. Tests (`*.test.*`, `*.spec.*`, `__tests__`), locale dictionaries (`src/shared/locales/**`) and declaration files (`*.d.ts`) are exempt because their size follows test cases, translation data or generated types rather than module responsibility.

New or refactored modules should stay under 600 lines where practical. Once a file approaches 800 lines, review it for splitting along responsibility or domain boundaries; never evade the ceiling by compressing formatting, combining statements or moving comments. When splitting a file, keep its public entry exports compatible and commit one module per atomic commit. See rule 16 in `AGENTS.md`.

### Public blog e2e fixture

The public-blog e2e suite expects the newest fixture post (`long-token`) to serve a stored render snapshot. If that audit fixture was inserted with a placeholder `render_key`, the article page shows its empty state instead of a reading surface. `scripts/fixture-blog-e2e.mjs` repairs the fixture through the real channel:

1. it patches the post's note to valid blog frontmatter (`blogType: post`, `isPublished: true`);
2. it runs `captureBlogSnapshot` — the same builder the admin publish panel uses — in a Chrome page served by the Vite dev server;
3. it sends the snapshot to `POST /api/blog/admin/posts/:noteId/publish`, so the server writes R2 and the `render_*` columns. The script never writes D1 or R2 directly and never changes the slug or title.

The script is idempotent: when the stored content hash and the public render HTML already match, it prints a ready message and publishes nothing.

```bash
# Vite dev server, for the client modules behind /src
npm run dev -- --port 7713 --strictPort

# API over the persist directory the e2e run uses
XDG_CONFIG_HOME=/home/kubuntu/.cache/xdg-config npx wrangler dev --local \
  --persist-to /tmp/e2e-fixture-verify --config dist/inkstone/wrangler.json \
  --port 7732 --ip 127.0.0.1 --var BLOG_PROXY_KEY:theme-key

# Owner session: copy the inkstone_session cookie from a signed-in browser,
# or pass --session-cookie "inkstone_session=<value>"
node scripts/fixture-blog-e2e.mjs --base-url http://127.0.0.1:7732 \
  --dev-url http://localhost:7713 --proxy-key theme-key --session-token <64-hex-token>
```


## Repository layout

```text
src/
├── client/   React interface, editor, preview, and local state
├── shared/   Shared types, limits, locale resources, and Markdown utilities
└── worker/   Hono API, authentication, D1 access, sync, sharing, and backups
public/       Static assets
scripts/      Repository checks and end-to-end verification scripts
tests/        Cross-module regression tests
```

## Security and contributions

Read [`SECURITY.md`](./SECURITY.md) before reporting a vulnerability. Development setup and contribution requirements are documented in [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## License

Inkstone is distributed under the [GNU Affero General Public License v3.0 only](./LICENSE), using the SPDX identifier `AGPL-3.0-only`.

Because Inkstone is offered as a network service, clause 13 of that license applies to anyone who interacts with it over a network: they must be able to obtain the corresponding source, including any modifications made for that deployment. The reference source is this repository; a self-hosted instance that changes the code has to expose its own corresponding source to its users. See [`NOTICE`](./NOTICE) for the parts of the codebase that are derived from other AGPL-3.0-only projects.
