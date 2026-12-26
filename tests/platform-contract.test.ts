// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { securityHeaders } from '../src/worker/lib/security-headers'
import { isDrainFire } from '../src/worker/index'
import { SCHEDULED_CRON, scheduledSlot } from '../src/worker/scheduled-plan'

// Nothing else in this repository reads the deployment configs or the lockfile, so the
// claims in SECURITY.md had no mechanical check at all. These assertions are that check.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const config = (path: string) => read(`../${path}`)

const SECURITY_DEPENDENT_FLAGS = 'global_fetch_strictly_public'

it('every runnable Worker config keeps the SSRF hard boundary', () => {
  for (const file of ['wrangler.toml', 'wrangler.kv.toml']) {
    const text = config(file)
    expect(text, `${file} deploys a Worker`).toContain('main = "src/worker/index.ts"')
    expect(text, `${file} must block internal and metadata addresses`)
      .toContain(SECURITY_DEPENDENT_FLAGS)
  }
  // The demo form is static assets only, so it must not grow a Worker entry point.
  expect(config('wrangler.demo.toml')).not.toContain('main = ')
})

it('the two storage shapes cannot overwrite each other’s bindings', () => {
  const names = ['wrangler.toml', 'wrangler.kv.toml', 'wrangler.demo.toml']
    .map((file) => /^name = "(.+)"$/m.exec(config(file))![1])
  expect(new Set(names).size).toBe(names.length)
})

it('no config leaves version preview URLs as a second public entry point', () => {
  for (const file of ['wrangler.toml', 'wrangler.kv.toml']) {
    expect(config(file), `${file} must disable preview URLs`).toContain('preview_urls = false')
  }
})

it('separates reminders, notes trash purge and maintenance onto their own cron triggers', () => {
  // The cadence lives in a deployment file, so no Worker-side test could ever notice it drifting back
  // to a single every-minute pattern that stacks every heavy sweep onto one invocation's CPU budget.
  for (const file of ['wrangler.toml', 'wrangler.kv.toml']) {
    const declaration = /^crons = \[(.*)\]$/m.exec(config(file))
    expect(declaration, `${file} must declare cron triggers`).not.toBeNull()
    const patterns = [...declaration![1]!.matchAll(/"([^"]+)"/g)].map((match) => match[1]!)
    expect(patterns.slice().sort(), `${file} cron triggers drifted from the schedule plan`)
      .toEqual(Object.values(SCHEDULED_CRON).slice().sort())
  }
  const noon = Date.UTC(2026, 9, 18, 12, 0)
  expect(scheduledSlot(SCHEDULED_CRON.minute, noon)).toBe('minute')
  expect(scheduledSlot(SCHEDULED_CRON.notesTrash, noon)).toBe('notes-trash')
  expect(scheduledSlot(SCHEDULED_CRON.maintenance, noon)).toBe('maintenance')
  // Unknown trigger strings fall back by minute so a drifted deployment never loses a group.
  expect(scheduledSlot(undefined, noon + 15 * 60_000)).toBe('notes-trash')
  expect(scheduledSlot(undefined, noon + 30 * 60_000)).toBe('maintenance')
  expect(scheduledSlot(undefined, noon + 7 * 60_000)).toBe('minute')
  const hour = Array.from({ length: 60 }, (_, minute) => Date.UTC(2026, 9, 18, 12, minute))
  expect(hour.filter((time) => isDrainFire(time)), 'the drains must not run sixty times an hour').toHaveLength(3)
})

it('keeps lockfile sources on the pinned registries with content hashes', () => {
  const lock = JSON.parse(read('../package-lock.json')) as {
    packages: Record<string, { resolved?: string; integrity?: string; hasInstallScript?: boolean }>
  }
  // Mirror-sourced `resolved` entries were normalised to the official registry once the
  // recorded hashes were confirmed identical there; new drift must be deliberate.
  const allowedHosts = new Set(['registry.npmjs.org'])
  // Postinstall code runs before any Worker policy applies, so the set is allow-listed.
  const allowedInstallScripts = new Set([
    'node_modules/core-js-pure',
    'node_modules/esbuild',
    'node_modules/fsevents',
    'node_modules/workerd',
    // tesseract.js only prints an Open Collective donation notice here; it downloads nothing and
    // changes no build output. Its OCR engine and language assets load at runtime instead.
    'node_modules/tesseract.js',
    // Wrangler now pins its own workerd beside itself; it is the same runtime package as the
    // top-level entry, whose postinstall resolves the platform binary.
    'node_modules/wrangler/node_modules/workerd',
  ])
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!name || !entry.resolved) continue
    const url = new URL(entry.resolved)
    expect(url.protocol, `${name} is not fetched over https`).toBe('https:')
    expect(allowedHosts.has(url.host), `${name} comes from ${url.host}`).toBe(true)
    expect(entry.integrity, `${name} has no integrity hash`).toBeTruthy()
    if (entry.hasInstallScript) {
      expect(allowedInstallScripts.has(name), `${name} added an install script`).toBe(true)
    }
  }
})

// The sanitising chain decides what the browser is allowed to execute, so a floating range
// means one `npm install` can swap the implementation with no gate going red.
it('pins the sanitising and rendering chain to exact versions', () => {
  const pkg = JSON.parse(read('../package.json')) as { dependencies: Record<string, string> }
  const pinned = [
    'dompurify', 'pele', 'katex', 'markdown-it', 'markdown-it-anchor',
    'markdown-it-footnote', 'markdown-it-mark', 'markdown-it-task-lists', 'prismjs',
  ]
  for (const name of pinned) {
    const range = pkg.dependencies[name]
    expect(range, `${name} is missing`).toBeTruthy()
    expect(range, `${name} floats at ${range}`).toMatch(/^\d+\.\d+\.\d+$/)
  }
})

it('SECURITY.md keeps describing the guards that actually exist', () => {
  const security = read('../SECURITY.md')
  const quota = read('../src/worker/db/quota.ts')
  const passcode = read('../src/shared/share-passcode.ts')
  const request = read('../src/worker/lib/request.ts')

  expect(security).toContain(SECURITY_DEPENDENT_FLAGS)
  expect(security).toContain('SETUP_TOKEN')
  expect(security).toContain('DO_AUTH_KEY')

  const minChars = Number(/sharePasscodeMinLength: (\d+)/.exec(read('../src/shared/constants.ts'))![1])
  expect(passcode).toContain('LIMITS.sharePasscodeMinLength')
  expect(security).toContain(`at least ${minChars} characters`)

  const setupFloor = Number(
    /expected\.length < (\d+)/.exec(read('../src/worker/routes/auth.ts'))![1],
  )
  expect(security).toContain(`at least ${setupFloor} characters`)

  expect(quota).toContain('LIMITS.notesMaxPerUser')
  expect(request).toContain('CF-Connecting-IP')
})

it('the only client IP rule set is the one that checks for cf', () => {
  const sources = [
    'src/worker/routes/auth.ts',
    'src/worker/routes/share.ts',
    'src/worker/mcp/oauth.ts',
    'src/worker/lib/request.ts',
  ]
  for (const file of sources) {
    if (file.endsWith('request.ts')) continue
    expect(read(`../${file}`), `${file} must not read CF-Connecting-IP itself`)
      .not.toContain('CF-Connecting-IP')
  }
  expect(read('../src/worker/mcp/oauth.ts')).toContain('requestClientIp(request)')
})

it('lets the page itself ask for camera and microphone, and keeps location shut', () => {
  const policy = securityHeaders('https://note.test/')['Permissions-Policy']
  expect(policy).toContain('microphone=(self)')
  // The QR workshop's live scanner calls getUserMedia({video}); a refused policy kills that feature
  // in the deployed app even though every unit test passes, so it is pinned here.
  expect(policy).toContain('camera=(self)')
  expect(policy).toContain('geolocation=()')
})

it('relaxes script-src for the wasm interpreter and for nothing else at runtime', () => {
  const strict = securityHeaders('https://note.test/')['Content-Security-Policy']
  const dev = securityHeaders('https://note.test/', { allowDevInlineScripts: true })['Content-Security-Policy']
  const scriptSrc = "script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com https://challenges.cloudflare.com"

  expect(strict).toContain(`${scriptSrc};`)
  const strictScriptSrc = /script-src([^;]*)/.exec(strict)?.[1] ?? ''
  expect(strictScriptSrc).not.toContain("'unsafe-inline'")
  // The template engine is WebAssembly, so compiling a .wasm has to be allowed; executing a string
  // as code is the thing that stays refused, and `'wasm-unsafe-eval'` is what draws that line.
  expect(strictScriptSrc).toContain("'wasm-unsafe-eval'")
  expect(strictScriptSrc).not.toContain("'unsafe-eval'")
  // the relaxation touches that one source expression and no other directive
  expect(dev).toContain(`${scriptSrc} 'unsafe-inline';`)
  expect(dev.replace(`${scriptSrc} 'unsafe-inline'; `, `${scriptSrc}; `)).toBe(strict)

  // opting in requires a Vite dev build *and* an HTML response, so /api/* stays strict
  const app = read('../src/worker/app.ts')
  expect(app).toContain('import.meta.env?.DEV === true')
  expect(app).toContain("includes('text/html')")
  // the provider/MCP edge responses build their own headers and never opt in
  expect(read('../src/worker/index.ts')).not.toContain('allowDevInlineScripts')
})
