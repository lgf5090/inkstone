import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_CATALOG = path.join(REPO_ROOT, 'src', 'shared', 'development', 'xget', 'catalog.ts')

export function parseUpstreamCatalog(source) {
  const start = source.indexOf('PLATFORM_CATALOG')
  if (start < 0) throw new Error('PLATFORM_CATALOG was not found in the upstream catalog')
  const end = source.indexOf('}', start)
  const block = source.slice(start, end)
  const platforms = new Map()
  for (const match of block.matchAll(/^\s*'?([a-z0-9][a-z0-9-]*)'?:\s*'([^']+)'/gm)) {
    platforms.set(match[1], match[2])
  }
  if (platforms.size === 0) {
    throw new Error('PLATFORM_CATALOG parsed zero platforms; the upstream format may have changed')
  }
  return platforms
}

export function parseInkstoneCatalog(source) {
  const keys = [...source.matchAll(/key:\s*'([^']+)'/g)].map((match) => match[1])
  const bases = [...source.matchAll(/upstreamBase:\s*'([^']+)'/g)].map((match) => match[1])
  if (keys.length !== bases.length) {
    throw new Error(`catalog.ts declares ${keys.length} keys but ${bases.length} upstream bases`)
  }
  return new Map(keys.map((key, index) => [key, bases[index]]))
}

function withoutTrailingSlash(value) {
  return value.replace(/\/+$/, '')
}

export function diffCatalogs(upstream, ours) {
  const missing = [...upstream.keys()].filter((key) => !ours.has(key))
  const absent = [...ours.keys()].filter((key) => !upstream.has(key))
  const changed = [...upstream.entries()]
    .filter(
      ([key, base]) => ours.has(key) && withoutTrailingSlash(ours.get(key)) !== withoutTrailingSlash(base),
    )
    .map(([key, base]) => ({ key, ours: ours.get(key), upstream: base }))
  return { missing, absent, changed }
}

function formatDrift(diff) {
  const lines = []
  if (diff.missing.length > 0) lines.push(`missing from catalog.ts: ${diff.missing.join(', ')}`)
  if (diff.absent.length > 0) lines.push(`no longer upstream: ${diff.absent.join(', ')}`)
  for (const entry of diff.changed) {
    lines.push(`base URL changed for ${entry.key}: ${entry.ours} != ${entry.upstream}`)
  }
  return lines
}

export function main(env = process.env) {
  const upstreamDir = env.XGET_UPSTREAM_DIR
  const catalogFile = env.XGET_CATALOG_FILE ?? DEFAULT_CATALOG

  if (!upstreamDir) {
    console.log(
      'xget upstream drift check skipped: set XGET_UPSTREAM_DIR to an Xget checkout to compare the platform catalog',
    )
    return 0
  }

  const upstreamFile = path.join(upstreamDir, 'src', 'config', 'platform-catalog.js')
  if (!fs.existsSync(upstreamFile)) {
    console.log(
      `xget upstream drift check skipped: ${upstreamFile} is not available (check XGET_UPSTREAM_DIR)`,
    )
    return 0
  }

  try {
    const upstream = parseUpstreamCatalog(fs.readFileSync(upstreamFile, 'utf8'))
    const ours = parseInkstoneCatalog(fs.readFileSync(catalogFile, 'utf8'))
    const lines = formatDrift(diffCatalogs(upstream, ours))

    if (lines.length > 0) {
      console.error(`xget upstream drift detected (${lines.length}):`)
      for (const line of lines) console.error(`  ${line}`)
      return 1
    }

    console.log(`xget upstream drift check passed: ${ours.size} platforms match ${upstreamFile}`)
    return 0
  } catch (error) {
    console.error(`xget upstream drift check failed to parse catalog: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main()
}
