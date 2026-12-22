# Project App Architecture and API Notes

This document records the behaviour that is not obvious from the route handlers alone.

## Module Map

- `src/shared/project/`: pure schemas, view evaluation, formulas, rollups, statistics, Markdown/CSV rendering and date helpers shared by the Worker and the client.
- `src/worker/project/`: D1-backed domain modules (`boards.ts`, `cards.ts`, `bundle.ts`, `versions.ts`, `relations.ts`, `archive.ts`, ...), route registration files (`routes-*.ts`) and cross-cutting helpers (`auth.ts`, `routes-support.ts`, `d1-budget.ts`, `share-cache.ts`).
- `src/client/features/project/`: project UI, store, offline outbox and API client. Styles live in `src/client/styles/project-views.css`.

## Authorization and Data Shaping

- `requireBoard` hides boards the caller cannot see behind 404; roles are ordered `owner > admin > editor > commenter > viewer`.
- Field-level permissions (`viewRoles`, `editRoles`) are enforced through `projectCardForRole` / `projectPropertiesForRole` / `assertProjectValuesWritable`. Cross-board relation values are redacted in `bundle.ts` before any export, public share, duplicate or archive path sees the bundle.
- Route writes that need full-board reads use `readAllProjectBoardBundle` (paginated in pages of `PROJECT_LIMITS.bundleCards = 200`); interactive reads use `readProjectBoardBundle` and may return `cardsHasMore` / `cardsNextCursor` / `cardsTruncated`.

## Shared Views and Personal Preferences

- Shared view structure lives in `project_views`; `PATCH /api/project/views/:id` can write shared `fields`, and the API schema accepts them.
- The client UI's filter, sort, grouping, column and layout controls currently store per-user overrides in `settings.project.personalViews`; they do not mutate the shared view row. Treat personal preferences as "only visible to me"; cross-device personal sync follows the account settings record.

## Public Shares and Calendar Feeds

- `POST /api/project/public/:slug` returns a read-only bundle capped at `PROJECT_LIMITS.bundleCards` cards. When more cards exist the response carries `cardsHasMore: true` and `cardsTruncated: true`.
- Public bundles are cached in-process for 30 seconds per board; any successful board write invalidates that board's cache through `touchProjectBoard`.
- Unpassworded public responses may be sent with `Cache-Control: public, max-age=30` and `X-Robots-Tag: noindex`; password-protected reads use `private, no-store`.
- `GET /api/project/public/:slug/calendar.ics` accepts the share password either as `?password=...` or HTTP Basic auth (`username:password`). Calendar polling never increments the share's view counter (`countView: false`).

## API Tokens

- Tokens are stored as SHA-256 hashes with `read` or `write` scope. `boardId` binds a token to one board; an empty `boardId` creates an account-level token that can access every board the owning user can access.
- Token management endpoints (`/tokens`, board webhooks, board integrations) are session-only (`TOKEN_SESSION_ONLY_PATH`), so a token can never mint another token or register a new outbound target.
- The UI creates board-scoped tokens by default; account-level tokens remain available for account-wide automation.

## Performance and Safety Limits

- `d1-budget.ts` wraps D1 calls for project requests (query and result-size budgets) and skips the streaming export route; limit violations return 429 `project_query_budget` or 413 instead of hitting platform limits.
- Rollups group target cards by board, cap target cards and recursion depth (`PROJECT_LIMITS.rollupTargetCards`, `rollupDepth`), and mark `rollupTruncated` when capped.
- Bulk/expensive endpoints (external links and board archive export) consume per-user attempt budgets in addition to role checks.
- Idempotency receipts are stored only for JSON write bodies up to 64 KB; secret-bearing endpoints and larger or non-JSON bodies bypass receipt storage so generated secrets are never persisted in D1.