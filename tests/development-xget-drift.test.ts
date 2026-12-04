// @vitest-environment node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = path.resolve('scripts/check-xget-upstream-drift.mjs')
const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xget-drift-'))
  tempDirs.push(dir)
  return dir
}

function upstreamFixture(entries: Record<string, string>): string {
  const dir = tempDir()
  fs.mkdirSync(path.join(dir, 'src', 'config'), { recursive: true })
  const body = Object.entries(entries)
    .map(([key, base]) => `  ${key}: '${base}',`)
    .join('\n')
  fs.writeFileSync(
    path.join(dir, 'src', 'config', 'platform-catalog.js'),
    `export const PLATFORM_CATALOG = {\n${body}\n}\n`,
  )
  return dir
}

function catalogFixture(entries: Record<string, string>): string {
  const file = path.join(tempDir(), 'catalog.ts')
  const body = Object.entries(entries)
    .map(([key, base]) => `  {\n    key: '${key}',\n    upstreamBase: '${base}',\n  },`)
    .join('\n')
  fs.writeFileSync(file, `export const XGET_PLATFORMS = [\n${body}\n]\n`)
  return file
}

function envWithout(...names: string[]): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !names.includes(key)))
}

function run(env: NodeJS.ProcessEnv): { status: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [SCRIPT], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, output }
  } catch (error) {
    const failure = error as { status?: number | null; stdout?: string; stderr?: string }
    return { status: failure.status ?? -1, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` }
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('the Xget upstream drift check', () => {
  it('skips cleanly when no upstream checkout is configured', () => {
    const result = run(envWithout('XGET_UPSTREAM_DIR', 'XGET_CATALOG_FILE'))
    expect(result.status).toBe(0)
    expect(result.output).toContain('skipped')
  })

  it('passes when every upstream platform and base URL is mirrored', () => {
    const result = run({
      ...envWithout('XGET_UPSTREAM_DIR', 'XGET_CATALOG_FILE'),
      XGET_UPSTREAM_DIR: upstreamFixture({ gh: 'https://github.com', npm: 'https://registry.npmjs.org' }),
      XGET_CATALOG_FILE: catalogFixture({ gh: 'https://github.com', npm: 'https://registry.npmjs.org/' }),
    })
    expect(result.status).toBe(0)
    expect(result.output).toContain('passed: 2 platforms')
  })

  it('fails on a platform the catalog is missing', () => {
    const result = run({
      ...envWithout('XGET_UPSTREAM_DIR', 'XGET_CATALOG_FILE'),
      XGET_UPSTREAM_DIR: upstreamFixture({ gh: 'https://github.com', npm: 'https://registry.npmjs.org' }),
      XGET_CATALOG_FILE: catalogFixture({ gh: 'https://github.com' }),
    })
    expect(result.status).toBe(1)
    expect(result.output).toContain('missing from catalog.ts: npm')
  })

  it('fails on a stale platform and a moved base URL', () => {
    const result = run({
      ...envWithout('XGET_UPSTREAM_DIR', 'XGET_CATALOG_FILE'),
      XGET_UPSTREAM_DIR: upstreamFixture({ gh: 'https://github.com' }),
      XGET_CATALOG_FILE: catalogFixture({
        gh: 'https://github.example',
        retired: 'https://retired.example',
      }),
    })
    expect(result.status).toBe(1)
    expect(result.output).toContain('no longer upstream: retired')
    expect(result.output).toContain('base URL changed for gh')
  })
})
