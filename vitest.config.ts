import { createRequire } from 'node:module'
import { dirname, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vitest/config'

const resolve = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const require = createRequire(import.meta.url)

/**
 * A `.wasm` import, the way the platform serves it.
 *
 * In a deployment the bundler turns a WebAssembly file into a module compiled at deploy time; Workers
 * refuse to compile one from bytes at runtime. Vite would instead hand back an asset URL, which is a
 * string — so a test of the interpreter would be testing a path the product never takes. This compiles
 * the file the way the platform does, which is the whole point: the sandbox test runs the real engine.
 *
 * The specifier is claimed at `resolveId` rather than `load`, because Vite's own asset handling answers
 * first otherwise and hands back the URL this plugin exists to avoid.
 */
/** The query this hook appends to a wasm file, so its own ids are recognisable and never re-claimed. */
const MARKER = '?inkstone-wasm-module'

const wasmAsModule = (): Plugin => ({
  name: 'inkstone:wasm-module',
  enforce: 'pre',
  resolveId(source, importer) {
    // A package may expose its module under a subpath rather than a file name — `pkg/wasm` is the usual
    // shape — so that specifier is followed to the file it names. A relative path is resolved against the
    // module that wrote it, which is the only reading that means anything. An id this hook already claimed
    // is left alone, or the marker would be applied to itself.
    //
    // A trailing `?url` is accepted and discarded on purpose. The browser wants the asset as a URL the
    // engine's own glue fetches, while a test wants a compiled module, and the consumer (`templater/worker/
    // vm.ts`) inspects which it got. Without matching the query here the `?url` spelling would fall through
    // to Node, which reads the path relative to the process root and fails with a missing file.
    if (source.includes(MARKER)) return null
    const specifier = source.split('?')[0] ?? ''
    const isPackageSubpath = /^[^./\\][^:]*\/wasm$/.test(specifier)
    // A package may also name the file itself (`@resvg/resvg-wasm/index_bg.wasm`); its `exports`
    // map decides the real path, and Node's own wasm loader would otherwise try to resolve the
    // module's imports as packages (`wbg`) instead of handing back a module.
    const isPackageWasmFile = /^[^./\\][^:]*\.wasm$/.test(specifier)
    const isRelative = specifier.startsWith('.') && specifier.endsWith('.wasm')
    if (!isRelative && !isPackageSubpath && !isPackageWasmFile) return null
    const path = isRelative && importer
      ? resolvePath(dirname(importer.startsWith('file:') ? fileURLToPath(importer) : importer), specifier)
      : require.resolve(specifier)
    if (!path.endsWith('.wasm')) return null
    return `${path}${MARKER}`
  },
  load(id) {
    if (!id.includes(MARKER)) return null
    const path = id.split('?')[0] ?? ''
    return `import { readFileSync } from 'node:fs'\nexport default new WebAssembly.Module(readFileSync(${JSON.stringify(path)}))\n`
  },
})

/**
 * `node:sqlite` is absent from Node 22's `builtinModules`, so Vitest's forced `noExternal` leaves it to
 * Vite's browser externalization, which refuses to bundle it for the jsdom project. Loading the real
 * builtin through `createRequire` keeps those suites runnable without changing their environment, and
 * the D1 doubles still get the same database object the Worker uses in production.
 */
const nodeSqlite = (): Plugin => ({
  name: 'inkstone:node-sqlite',
  enforce: 'pre',
  resolveId(source) {
    return source === 'node:sqlite' ? 'virtual:inkstone-node-sqlite' : null
  },
  load(id) {
    if (id !== 'virtual:inkstone-node-sqlite') return null
    return [
      "import { createRequire } from 'node:module'",
      "const require = createRequire(process.cwd() + '/package.json')",
      "export const DatabaseSync = require('node:sqlite').DatabaseSync",
    ].join('\n')
  },
})

export default defineConfig({
  plugins: [wasmAsModule(), nodeSqlite()],
  resolve: {
    alias: {
      '@': resolve('./src/client'),
      '@shared': resolve('./src/shared'),
      'cloudflare:workers': resolve('./tests/doubles/cloudflare-workers.ts'),
    },
  },
  test: {
    // The suite's own tail decides this number. Measured over a full parallel run of every file:
    // one test is 8 ms at the median and 1.5 s at p99, but 38 files hold at least one test above
    // 1.5 s — a 19.8k-note vault rebuilt step by step, a 120-card board mounted six ways, a gate
    // that parses every source file — and those stretch three to five times when the machine is
    // busy. Re-running the whole suite under 24 extra CPU hogs took the source-scanning gate to
    // 12 s, where the five-second default this replaces left it red. Files whose work is far above
    // the line still state their own budget (kanban render, calendar vault); this is the net under
    // the rest, so a heavy test says so out loud instead of racing a stopwatch it cannot win.
    // The last thirty seconds are for the files whose first import in a fresh worker transforms a
    // large module graph — `assistant-mcp-client.test.ts` pulls in the whole tool registry, whose
    // cold transform alone measured 26 s — and for the handful of suites that time out only when the
    // whole unit run is competing for the CPU, never when they run alone.
    testTimeout: 60_000,
    // The API tester is the one module whose coverage is held to a floor. It shipped with several
    // request paths that no test touched, and the gates cannot see that in a green run. The scope is
    // the module's own files, so a number that moves means this code changed, not the rest of the app.
    coverage: {
      provider: 'v8',
      include: [
        'src/client/features/development/api-tester/**/*.{ts,tsx}',
        'src/shared/development/api-tester/**/*.ts',
        'src/worker/development/api-tester/**/*.ts',
        'src/worker/routes/development-api-tester.ts',
      ],
      exclude: [
        // The sandbox's worker half is bundled as source text and run in a second context; the
        // instrumented copy here is never the code that executes, so it would always read as zero.
        'src/client/features/development/api-tester/lib/script.worker.ts',
      ],
      // A summary on stdout; the gate exists to be read in a terminal, not to publish a site.
      reporter: ['text-summary'],
      // Thresholds are one point under the measured floor (lines 83.6, statements 81.0, functions
      // 72.3, branches 70.7): a real regression drops a point or more, while splitting a file or
      // adding an untested branch does not trip the gate by itself.
      thresholds: {
        lines: 82,
        statements: 80,
        functions: 71,
        branches: 69,
      },
    },
    // Hooks get the same 30 s budget as tests. The first `initI18n()` in a jsdom worker loads and
    // transforms every locale chunk; under a full parallel run that shared step can exceed the
    // 10 s default even though no individual test is near its own timeout.
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'jsdom',
          environment: 'jsdom',
          // `.tsx` joins `.ts` here because the organizer's icon picker is a component and its test
          // spoke the component suffix — under the old pair of globs that file was collected by no
          // project at all and never ran once. The scratch-probe marker (`*.tmp.*`) stays excluded.
          include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'tests/**/*.test.ts', 'tests/**/*.test.tsx'],
          // The last entry is the scratch-probe marker: a `*.tmp.*` file is a measurement in flight,
          // and it is the tsconfig exclusion plus tests/no-scratch-test-files.test.ts that make it
          // invisible to the gates and impossible to leave behind.
          exclude: ['src/worker/lib/request.test.ts', 'src/client/demo/backend.test.ts', 'src/worker/lib/obsidian-import.test.ts', 'tests/backup-retention.test.ts', 'src/client/lib/linter/**', '**/*.tmp.*'],
          server: {
            deps: {
              // Both halves of the interpreter, so the `.wasm` import inside the variant reaches this
              // config's own loader instead of Node's, which cannot read a WebAssembly file as a module.
              inline: ['@cloudflare/workers-oauth-provider', 'quickjs-emscripten-core', '@jitl/quickjs-wasmfile-release-sync', '@resvg/resvg-wasm'],
            },
          },
        },
      },
      {
        extends: true,
        test: {
          // The linter's own suite, in a UTC worker. Several ported fixtures state a file timestamp
          // with an explicit offset and compare it to a wall clock, which is only decidable in one
          // zone; the reference project's CI runs UTC, so the fixtures were written that way. Giving
          // them a project of their own keeps that assumption in one place instead of leaking a
          // process-wide TZ change into every other suite.
          name: 'linter',
          environment: 'jsdom',
          include: ['src/client/lib/linter/**/*.test.ts'],
          exclude: ['**/*.tmp.*'],
          setupFiles: ['src/client/lib/linter/__tests__/i18n-setup.ts'],
          env: { TZ: 'UTC' },
        },
      },
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['src/worker/lib/request.test.ts', 'src/client/demo/backend.test.ts', 'src/worker/lib/obsidian-import.test.ts', 'tests/backup-retention.test.ts'],
        },
      },
    ],
  },
})
