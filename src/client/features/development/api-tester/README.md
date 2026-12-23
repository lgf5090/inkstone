# API Tester User and Security Guide

This document summarizes the main capabilities, data boundaries, and security notes of the API Tester module in the `development` app.

## Features

- **Requests and collections**: REST / GraphQL / WebSocket requests, folders and request trees, tags, favorites, drag-and-drop ordering, multi-select, search, and filtering.
- **Environments and variables**: workspace environments, global variables, collection variables, and runner-scoped variables with nested `{{variable}}` resolution, 30+ dynamic variables (such as `{{$guid}}`), autocomplete, and secret masking; environments can be imported and exported individually.
- **Authentication**: inherit / explicit no-auth, Bearer, Basic, API Key (header/query), OAuth2 (authorization code with PKCE, refresh token, `client_credentials`), JWT Bearer (HS256/384/512), AWS SigV4, and Digest.
- **Request bodies**: none / JSON / form-urlencoded / form-data / raw / binary; JSON supports highlighting, formatting, and syntax validation; files are uploaded through temporary server-side storage.
- **Response panel**: Pretty (JSON tree, syntax highlighting, sandboxed HTML preview), Raw virtual scrolling and search, Headers, Cookies, Tests, Console, and Timing (TTFB/download/total); SSE responses stream incrementally through the request-level SSE toggle or an explicit `Accept: text/event-stream` header, and oversized JSON parses lazily when Pretty is opened.
- **WebSocket**: encrypted short-lived tickets, per-user connection caps, automatic reconnect, text/binary frames, message search, request headers, and comma-separated subprotocol negotiation.
- **Scripts**: pre-request and test scripts run in a QuickJS WASM sandbox with common `pm.*` APIs (`pm.test`, `pm.expect` assertion chains, `pm.response`, `pm.request`, `pm.environment` / `pm.globals` / `pm.collectionVariables` / `pm.variables` / `pm.iterationData`, `pm.info`, `pm.test.skip`).
- **Collection runner**: iterations, CSV/JSON data files, stop-on-error, request retries with exponential backoff, run-scoped environment writes and history control, and JSON / JUnit XML reports.
- **Import and export**: native state, Postman collections/environments, Insomnia, OpenAPI (JSON/YAML with `$ref`, path parameters, and security schemes), Swagger 2.0, and HAR; export native state, Postman, cURL, and multi-language code snippets; ignored source fields are reported after import.
- **API docs**: read-only preview generated from collection requests with Markdown, HTML, and OpenAPI 3.0.3 export.
- **Online mock server**: workspace-scoped mock routes (method, path, status, delay, headers, and body template) behind an unguessable workspace URL; supports `:param` path parameters, trailing `*` wildcards, `{{mock:*}}` templates, query/param references, automatic 204 CORS preflight, and workspace-level throttling.
- **History**: encrypted storage for the latest 100 entries with search, restore, single-entry delete, and pinning (up to 20 pinned entries exempt from rolling cleanup).

## Usage Notes

1. Use `Ctrl/Cmd + Enter` to send the active request and `Ctrl/Cmd + K` for the command palette. The settings menu controls split direction, timeout, and redirects.
2. Folder-level authentication and scripts are inherited by child requests; a request can explicitly choose "no auth" to override inheritance.
3. For OAuth2 authorization code flow, the redirect URI must be same-origin with the current site; PKCE generates and verifies `code_verifier` automatically.
4. To test an SSE endpoint, turn on the SSE toggle in the URL bar or add `Accept: text/event-stream` to request headers. Digest authentication needs a challenge round trip: the unauthenticated probe stays on the regular proxy channel and the signed retry can stream. Dynamic JWT and AWS SigV4 code snippets include concrete signed headers; Digest snippets carry a runtime notice because the challenge comes from the server.
5. A public mock URL has the form `<origin>/api/development/api-tester/mock/<workspaceId>/<token>/<path>`. It does not require login, so treat the workspace token as a capability URL rather than a confidential credential; deleting or disabling a route or deleting the workspace takes effect immediately.

## Security Boundaries

- **Server proxy and SSRF**: all HTTP / WebSocket requests pass Worker validation of protocol and private/reserved address ranges; redirects follow the same-origin policy with per-hop revalidation; proxy traffic is rate limited per user and per target host.
- **Credential protection**: workspace state and history use server-side envelope encryption; secret variables are masked in the client; failure logs are scrubbed through `errorLogContext`. Credential query parameters and sensitive request headers are redacted from history.
- **Script sandbox**: scripts run in QuickJS WASM inside a dedicated Web Worker with heap, stack, execution time, log, and script-length limits. DOM, network, and file access are unavailable, and `pm.sendRequest` fails explicitly.
- **Client rendering**: HTML previews use a `sandbox=""` iframe with CSP; JSON trees and code blocks do not inject unescaped HTML; sensitive inputs are hidden by default.
- **Mock and files**: public mock routes validate workspace tokens and are throttled per workspace, with uniform 404 responses for wrong tokens, methods, or paths. File uploads have type, size, and count limits, are owned by the workspace, and are cleaned up when a workspace is deleted.
- **Data limits**: state, history, request/response bodies, scripts, and mock routes all have size or count limits; exceeding a limit returns an explicit error instead of silently succeeding.

## Known Limits

- Team collaboration, shared workspaces, comments, version history/rollback, headless CLI/CI runs, proxy capture, mTLS, gRPC, Bruno/Hoppscotch/Thunder Client import, and HAR export are future platform roadmap items and are not part of this release.
- Postman export/import supports Digest and AWS SigV4; JWT configuration does not round-trip through the Postman collection format.
- Digest code snippets cannot precompute the `Authorization` header because it depends on the server's 401 challenge; the generated code includes a notice instead. SSE streaming requires either the request-level SSE toggle or an explicit `Accept: text/event-stream` header.