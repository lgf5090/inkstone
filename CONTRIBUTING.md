# Contributing to Inkstone

Thank you for helping improve Inkstone.

## Before opening a change

- Search existing issues and pull requests to avoid duplicate work.
- Keep changes focused. Separate unrelated refactors from bug fixes or features.
- Preserve Markdown source compatibility, import and backup compatibility, strict HTML sanitization, offline writes, and mobile behavior.
- User-facing text must use an English message ID from both locale resources. Do not use Chinese text or full sentences as translation keys.
- Literal Chinese text in source files is allowed only in `src/shared/locales/zh-CN.ts`. Tests for Chinese behavior must use locale values or Unicode escapes.
- Code comments are reserved for necessary file-level architecture notes and must be written in English.

## Development setup

```bash
npm ci
npm run hooks:install
npm run dev
```

`npm run hooks:install` points Git at `.githooks`: `pre-commit` lints staged JS/TS files and `pre-push` runs `npm run build:types`. Hooks are a fast local warning, not a replacement for CI.

The local application is available at `http://localhost:7712`. Wrangler stores local D1, R2, and Durable Object state under `.wrangler/state/`.

`npm run dev` omits the Workers AI binding so startup does not wait for a remote AI connection. The local Worker and MCP remain available, with keyword search instead of AI semantic search. Use `npm run dev:ai` to test real Workers AI (requires Cloudflare authentication and network access). Production builds keep the AI binding from `wrangler.toml`.

### Run the checks on the pinned Node version

`.nvmrc` pins the same version `package.json` declares in `engines` (`24.15.0`). Install it (`nvm install`, `fnm install --pin`, or `volta install node@24.15.0`) before running the gates.

The version is not a formality. From Node 22.4 the runtime defines its own lazy `localStorage` accessor on `globalThis`, and unless the process was started with `--localstorage-file` that accessor answers `undefined` instead of the implementation jsdom installs. Every test that touches stored state then fails for a reason that has nothing to do with the change under test: an unmodified checkout loses tens of files and hundreds of tests here, and one sampled file went from nine failures to none once the flag pointed the runtime at a file.

Where switching Node is not possible, give the runtime a throwaway file so the tests measure the code and not the environment:

```bash
NODE_OPTIONS="--localstorage-file=/tmp/inkstone-localstorage" npm run test:unit
```

```powershell
$env:NODE_OPTIONS = "--localstorage-file=$env:TEMP\inkstone-localstorage"; npm run test:unit
```

The file is a runtime artifact of your machine, not project output: keep it outside the working tree, as the paths above do, and remove it when you are done. Comparison between a run before your change and a run after it only means something when both used the same Node version and the same flag.

### Keep the edit loop focused

`npm run test:unit` is the release gate: it starts more than 1,200 files, each in a fresh environment, and takes minutes even when nothing is wrong. While editing, name the files or directories involved so Vitest builds only those:

```bash
npm run test:file -- tests/email/client-account-settings.test.ts
npm run test:file -- tests/email src/client/features/email
```

`npm run test:changed` follows the module graph from uncommitted files, and `npm run test:related -- <file>` does the same for one explicit file. Both spend roughly a minute building that graph before any test runs, so they pay off once a change touches a bounded area; a change to a widely imported module (locales, shared types) still selects most of the suite. `npm run test:watch` keeps the selected files running while you edit. Run `npm run test:unit` before committing.

## Required checks

Run the relevant focused tests while developing, then run the complete release gates before opening a pull request:

```bash
npm run gates:full
```

`gates:full` runs `gates` (forced client/worker/test typechecks, i18n, comments, file size, hooks, a11y, cycles, Xget checks, ESLint, Stylelint), the full unit suite, and the production build.

CI runs the same checks in `.github/workflows/gates.yml` on pull requests, pushes to `test`/`main`, and merge queue entries. Repository admins should make the `Static gates`, `Unit tests`, and `Production build` checks required and enable “Require branches to be up to date before merging” or a merge queue.

## Before merging a branch

- Sync the latest `test` into the branch (`git fetch origin && git merge origin/test`) and resolve conflicts before requesting final checks.
- Do not hand-pick one side for conflict-prone shared files. Renumber conflicting database migrations, re-run `node scripts/check-i18n.mjs`, and rebuild `scripts/check-comments.mjs` with `INKSTONE_COMMENTS_UPDATE=1 node --max-old-space-size=4096 scripts/check-comments.mjs --update` when the comment allowlist is stale.
- Re-run `npm run gates:full` after the sync; a branch that passed before merging `test` is not verified.
- Keep module branches short-lived. Prefer small, frequently merged pull requests over long-lived review branches merged in a batch.

Changes to Worker routes, persistence, synchronization, imports, exports, or backups should also run the isolated end-to-end suite described by `npm run test:e2e`.

## Releases

The root `package.json` is the only version source. The application imports its
`version` field at build time, and deployed instances compare that embedded
version with the official repository's `main` branch `package.json`. Set the
field to a stable SemVer value such as `0.2.0` only when that version is ready
to be announced to existing installations. Do not use a `v` prefix or a
prerelease identifier.

## Pull requests

Describe the user-visible outcome, important compatibility effects, security implications, and the exact checks you ran. Include screenshots for interface changes and explain narrow-screen behavior when layout is affected.

By contributing, you agree that your contribution is licensed under the repository's AGPL-3.0-only license, and you hold the rights to grant it. Do not open a pull request that copies source, tests or documentation text from an AGPL project (see [`NOTICE`](./NOTICE) for what is already derived) unless the change is reviewed and recorded there.
