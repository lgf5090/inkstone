import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CATALOG = path.join(REPO_ROOT, 'src', 'shared', 'development', 'xget', 'catalog.ts')
const META = path.join(REPO_ROOT, 'src', 'client', 'features', 'development', 'xget', 'utils', 'platform-meta.ts')
const EN_PLATFORMS = path.join(REPO_ROOT, 'src', 'shared', 'locales', 'en-US-development-xget-platforms.ts')
const ZH_PLATFORMS = path.join(REPO_ROOT, 'src', 'shared', 'locales', 'zh-CN-development-xget-platforms.ts')

function parseCatalog(source) {
  const entries = []
  for (const block of source.matchAll(/\{\s*key:\s*'([^']+)'[\s\S]*?\n\s*\},/g)) {
    const body = block[0]
    entries.push({
      key: block[1],
      category: body.match(/\bcategory:\s*'([^']+)'/)?.[1] ?? '',
      upstreamBase: body.match(/\bupstreamBase:\s*'([^']+)'/)?.[1] ?? '',
      example: body.match(/\bexample:\s*'([^']+)'/)?.[1] ?? '',
    })
  }
  return entries
}

function localeKeys(source) {
  return new Set([...source.matchAll(/^\s*"([^"]+)":/gm)].map((match) => match[1]))
}

export function checkPlatforms() {
  const catalog = parseCatalog(fs.readFileSync(CATALOG, 'utf8'))
  const errors = []
  if (catalog.length === 0) errors.push('catalog.ts declares no platforms')
  const keys = new Set()
  for (const entry of catalog) {
    if (keys.has(entry.key)) errors.push(`duplicate platform key: ${entry.key}`)
    keys.add(entry.key)
    if (!entry.upstreamBase.startsWith('https://')) {
      errors.push(`${entry.key}: upstreamBase must use https: ${entry.upstreamBase}`)
    }
    if (!entry.example.startsWith('/')) {
      errors.push(`${entry.key}: example must start with /: ${entry.example}`)
    }
  }
  const metaSource = fs.readFileSync(META, 'utf8')
  const metaKeys = new Set([...metaSource.matchAll(/^\s*'([^']+)':\s*'development\.xget\.platform\./gm)].map((m) => m[1]))
  for (const key of keys) {
    if (!metaKeys.has(key)) errors.push(`${key}: missing PLATFORM_DESCRIPTION_KEYS entry`)
  }
  for (const key of metaKeys) {
    if (!keys.has(key)) errors.push(`${key}: PLATFORM_DESCRIPTION_KEYS entry has no catalog platform`)
  }
  const en = localeKeys(fs.readFileSync(EN_PLATFORMS, 'utf8'))
  const zh = localeKeys(fs.readFileSync(ZH_PLATFORMS, 'utf8'))
  for (const key of keys) {
    const localeKey = `development.xget.platform.${key.replace(/-/g, '_')}.desc`
    if (!en.has(localeKey)) errors.push(`${key}: missing English locale key ${localeKey}`)
    if (!zh.has(localeKey)) errors.push(`${key}: missing Chinese locale key ${localeKey}`)
  }
  return { count: catalog.length, errors }
}

export function main() {
  const { count, errors } = checkPlatforms()
  if (errors.length > 0) {
    console.error(`xget platform check failed (${errors.length}):`)
    for (const error of errors) console.error(`  ${error}`)
    return 1
  }
  console.log(`xget platform check passed: ${count} platforms have metadata and translations`)
  return 0
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = main()
}