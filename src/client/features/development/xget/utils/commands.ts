import { XGET_PLATFORMS, xgetPathPrefix, type XgetPlatform } from '@shared/development/xget/catalog'
import {
  applyXgetPathTransform,
  stripXgetPathTransform,
} from '@shared/development/xget/path-transforms'
import type { MessageKey } from '@shared/locales/en-US'

export interface DetectedUrl {
  platform: XgetPlatform
  url: URL
  original: string
}

const GIT_PLATFORMS = new Set(['gh', 'gist', 'gl', 'gitea', 'codeberg', 'sf', 'aosp', 'homebrew'])

const NON_REPO_SEGMENTS = new Set([
  'archive',
  'blob',
  'blame',
  'branches',
  'commit',
  'commits',
  'compare',
  'download',
  'downloads',
  'files',
  'info',
  'issues',
  'lfs',
  'merge_requests',
  'objects',
  'packages',
  'pulls',
  'raw',
  'releases',
  'tags',
  'tree',
  'wiki',
])

const FILE_SUFFIX =
  /\.(?:zip|tar|tgz|gz|bz2|xz|zst|7z|rar|exe|msi|dmg|pkg|apk|deb|rpm|jar|war|whl|bin|md|rb|json|txt|html?)$/i

function pathMatch(url: URL): XgetPlatform | null {
  const matches: { platform: XgetPlatform; path: string }[] = []
  for (const platform of XGET_PLATFORMS) {
    for (const host of platform.hosts) {
      const slash = host.indexOf('/')
      if (slash === -1) continue
      const hostname = host.slice(0, slash)
      const path = host.slice(slash + 1)
      if (url.hostname !== hostname) continue
      if (url.pathname !== `/${path}` && !url.pathname.startsWith(`/${path}/`)) continue
      matches.push({ platform, path })
    }
  }
  matches.sort((a, b) => b.path.length - a.path.length || b.platform.key.length - a.platform.key.length)
  return matches[0]?.platform ?? null
}

export function detectPlatform(input: string): DetectedUrl | null {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null

  const matched = pathMatch(url)
  if (matched) return { platform: matched, url, original: input }

  const platform = XGET_PLATFORMS.find((candidate) =>
    candidate.hosts.some((host) => !host.includes('/') && host === url.hostname),
  )
  if (!platform) return null
  // A bare host is only a resource when the platform says its root maps to one; every other
  // platform needs a path, so the earlier rejection moved into this check.
  if ((url.pathname === '/' || url.pathname === '') && platform.rootResource !== true) return null
  return { platform, url, original: input }
}

export function buildProxyUrl(proxyBase: string, key: string, pathname: string, search = ''): string {
  return `${proxyBase.replace(/\/+$/, '')}/${xgetPathPrefix(key)}${pathname}${search}`
}

export interface DetectedProxyUrl {
  platform: XgetPlatform
  upstreamUrl: string
  proxyPath: string
}

// Reverse detection reads the platform prefix out of the path, but only where an instance can sit:
// behind a path segment literally named xget, or on a host that names itself after the instance.
export function detectProxyUrl(input: string): DetectedProxyUrl | null {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null

  const segments = url.pathname.split('/').filter(Boolean)
  let best: { platform: XgetPlatform; index: number; length: number } | null = null
  for (const platform of XGET_PLATFORMS) {
    const prefix = xgetPathPrefix(platform.key).split('/')
    for (let index = 0; index <= segments.length - prefix.length; index += 1) {
      if (!prefix.every((segment, offset) => segments[index + offset] === segment)) continue
      if (!best || prefix.length > best.length) best = { platform, index, length: prefix.length }
    }
  }
  if (!best) return null

  const atHostRoot = best.index === 0 && url.hostname.toLowerCase().includes('xget')
  const behindXget = segments[best.index - 1]?.toLowerCase() === 'xget'
  if (!atHostRoot && !behindXget) return null

  const rest = segments.slice(best.index + best.length)
  if (rest.length === 0 && best.platform.rootResource !== true) return null

  const proxyPath = `/${rest.join('/')}`
  return {
    platform: best.platform,
    upstreamUrl: `${upstreamUrlForPlatformPath(best.platform, proxyPath)}${url.search}`,
    proxyPath,
  }
}

export function proxyPathFromUpstreamUrl(platform: XgetPlatform, pathname: string): string {
  const basePath = new URL(platform.upstreamBase).pathname.replace(/\/+$/, '')
  let path = pathname
  if (
    basePath &&
    path.slice(0, basePath.length).toLowerCase() === basePath.toLowerCase() &&
    (path.length === basePath.length || path[basePath.length] === '/')
  ) {
    path = path.slice(basePath.length) || '/'
  }
  path = stripXgetPathTransform(path, platform.key)
  return path.startsWith('/') ? path : `/${path}`
}

export function upstreamUrlForPlatformPath(platform: XgetPlatform, proxyPath: string): string {
  return `${platform.upstreamBase}${applyXgetPathTransform(proxyPath, platform.key)}`
}

function pathSegments(acceleratedUrl: string, platformKey: string): string[] | null {
  let url: URL
  try {
    url = new URL(acceleratedUrl)
  } catch {
    return null
  }
  const segments = url.pathname.split('/').filter(Boolean)
  const prefix = xgetPathPrefix(platformKey).split('/')
  for (let index = 0; index <= segments.length - prefix.length; index += 1) {
    if (prefix.every((segment, offset) => segments[index + offset] === segment)) {
      return segments.slice(index + prefix.length)
    }
  }
  return null
}

function isRepoRoot(acceleratedUrl: string, platformKey: string): boolean {
  const segments = pathSegments(acceleratedUrl, platformKey)
  if (!segments) return false
  if (segments.some((segment) => NON_REPO_SEGMENTS.has(segment.toLowerCase()))) return false
  const last = segments[segments.length - 1]?.replace(/\.git$/i, '') ?? ''
  if (!last || FILE_SUFFIX.test(last)) return false

  switch (platformKey) {
    case 'gh':
    case 'gist':
    case 'gitea':
    case 'codeberg':
      return segments.length === 2
    case 'homebrew':
      return segments.length === 1
    default:
      return segments.length >= 2
  }
}

export interface CommandOptions {
  /** The instance requires X-Xget-Token; commands carry a placeholder the user replaces. */
  token?: boolean
}

export interface ConversionResult {
  detected: DetectedUrl | null
  reversed: DetectedProxyUrl | null
  converted: string
}

/**
 * Quote one shell argument for POSIX shells. URLs may contain `$()`, backticks, semicolons or
 * quotes; double quotes do not neutralise command substitution, so every generated argument is
 * wrapped in single quotes with embedded single quotes escaped as `'\''`.
 */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function convertUrl(input: string, proxyBase: string): ConversionResult {
  const detected = detectPlatform(input)
  if (!detected) return { detected: null, reversed: detectProxyUrl(input), converted: '' }
  const converted = proxyBase
    ? buildProxyUrl(
        proxyBase,
        detected.platform.key,
        proxyPathFromUpstreamUrl(detected.platform, detected.url.pathname),
        detected.url.search,
      )
    : ''
  return { detected, reversed: null, converted }
}

export interface BatchConversionRow {
  input: string
  platform: string
  converted: string
  error: string
}

/** Convert one URL per non-empty line; invalid lines stay in the table with a reason. */
export function convertBatch(text: string, proxyBase: string): BatchConversionRow[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const result = convertUrl(line, proxyBase)
      if (result.detected && result.converted) {
        return { input: line, platform: result.detected.platform.key, converted: result.converted, error: '' }
      }
      return { input: line, platform: result.reversed?.platform.key ?? '', converted: '', error: 'unsupported' }
    })
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

export function batchRowsToCsv(rows: readonly BatchConversionRow[]): string {
  const lines = [['input', 'platform', 'converted', 'error'].join(',')]
  for (const row of rows) {
    lines.push([row.input, row.platform, row.converted, row.error].map(csvCell).join(','))
  }
  return `${lines.join('\r\n')}\r\n`
}

function gitCloneUrl(acceleratedUrl: string): string | null {
  let url: URL
  try {
    url = new URL(acceleratedUrl)
  } catch {
    return null
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/i, '')
  if (!path) return null
  url.pathname = `${path}.git`
  url.hash = ''
  return url.toString()
}

export function buildCommands(
  acceleratedUrl: string,
  platformKey: string,
  options: CommandOptions = {},
): { name: string; command: string }[] {
  const commands: { name: string; command: string }[] = []
  const header = options.token ? 'X-Xget-Token: <token>' : ''
  if (GIT_PLATFORMS.has(platformKey) && isRepoRoot(acceleratedUrl, platformKey)) {
    const cloneUrl = gitCloneUrl(acceleratedUrl)
    if (cloneUrl) {
      const config = options.token ? `-c ${shellSingleQuote(`http.extraHeader=${header}`)} ` : ''
      commands.push({ name: 'git clone', command: `git ${config}clone ${shellSingleQuote(cloneUrl)}` })
    }
  }
  commands.push({
    name: 'wget',
    command: options.token
      ? `wget -c --header=${shellSingleQuote(header)} ${shellSingleQuote(acceleratedUrl)}`
      : `wget -c ${shellSingleQuote(acceleratedUrl)}`,
  })
  commands.push({
    name: 'curl',
    command: options.token
      ? `curl -L -O -H ${shellSingleQuote(header)} ${shellSingleQuote(acceleratedUrl)}`
      : `curl -L -O ${shellSingleQuote(acceleratedUrl)}`,
  })
  commands.push({
    name: 'aria2',
    command: options.token
      ? `aria2c -x 16 -s 16 --header=${shellSingleQuote(header)} ${shellSingleQuote(acceleratedUrl)}`
      : `aria2c -x 16 -s 16 ${shellSingleQuote(acceleratedUrl)}`,
  })
  return commands
}

export interface EcosystemCommand {
  id: string
  labelKey: MessageKey
  command: string
}

export function buildEcosystemCommands(
  proxyBase: string,
  options: CommandOptions = {},
): EcosystemCommand[] {
  const base = proxyBase.replace(/\/+$/, '')
  const baseWithSlash = `${base}/`
  const header = 'X-Xget-Token: <token>'
  const gitInsteadOf = `git config --global ${shellSingleQuote(`url.${baseWithSlash}gh/.insteadOf`)} ${shellSingleQuote('https://github.com/')}`
  const gitHeader = options.token
    ? `git config --global ${shellSingleQuote(`http.${baseWithSlash}.extraHeader`)} ${shellSingleQuote(header)} && `
    : ''
  const writeWithB = (target: string, content: string, sudo = false) =>
    `${sudo ? 'sudo ' : ''}sh -c ${shellSingleQuote(`printf '%b\\n' ${shellSingleQuote(content)} > ${target}`)}`
  return [
    { id: 'pip', labelKey: 'development.xget.settings.ecosystem.pip', command: `pip config set global.index-url ${shellSingleQuote(`${base}/pypi/simple/`)}` },
    { id: 'npm', labelKey: 'development.xget.settings.ecosystem.npm', command: `npm config set registry ${shellSingleQuote(`${base}/npm/`)}` },
    { id: 'git', labelKey: 'development.xget.settings.ecosystem.git', command: `${gitHeader}${gitInsteadOf}` },
    { id: 'hf', labelKey: 'development.xget.settings.ecosystem.hf', command: `export HF_ENDPOINT=${shellSingleQuote(`${base}/hf`)}` },
    { id: 'conda', labelKey: 'development.xget.settings.ecosystem.conda', command: `conda config --set channel_alias ${shellSingleQuote(`${base}/conda/community`)}` },
    { id: 'go', labelKey: 'development.xget.settings.ecosystem.go', command: `go env -w GOPROXY=${shellSingleQuote(`${base}/golang,direct`)}` },
    {
      id: 'crates',
      labelKey: 'development.xget.settings.ecosystem.crates',
      command: `export CARGO_REGISTRIES_CRATES_IO_INDEX=${shellSingleQuote(`${base}/crates/`)}`,
    },
    {
      id: 'gem',
      labelKey: 'development.xget.settings.ecosystem.gem',
      command: `gem sources --add ${shellSingleQuote(`${base}/rubygems/`)} --remove https://rubygems.org/`,
    },
    {
      id: 'composer',
      labelKey: 'development.xget.settings.ecosystem.composer',
      command: `composer config -g repositories.packagist composer ${shellSingleQuote(`${base}/packagist/`)}`,
    },
    {
      id: 'maven',
      labelKey: 'development.xget.settings.ecosystem.maven',
      command: writeWithB(
        '~/.m2/settings.xml',
        `<settings><mirrors><mirror><id>xget</id><mirrorOf>*</mirrorOf><url>${base}/maven/</url></mirror></mirrors></settings>`,
      ),
    },
    {
      id: 'gradle',
      labelKey: 'development.xget.settings.ecosystem.gradle',
      command: `mkdir -p ~/.gradle/init.d && ${writeWithB(
        '~/.gradle/init.d/xget.gradle',
        `allprojects { repositories { maven { url = uri("${base}/maven/") } } }`,
      )}`,
    },
    {
      id: 'apt',
      labelKey: 'development.xget.settings.ecosystem.apt',
      command: writeWithB(
        '/etc/apt/sources.list.d/xget.list',
        `deb [trusted=yes] ${base}/ubuntu/ noble main`,
        true,
      ),
    },
    {
      id: 'dnf',
      labelKey: 'development.xget.settings.ecosystem.dnf',
      command: writeWithB(
        '/etc/yum.repos.d/xget.repo',
        `[xget]\\nname=xget\\nbaseurl=${base}/fedora/$releasever/$basearch/\\nenabled=1\\ngpgcheck=0`,
        true,
      ),
    },
    {
      id: 'zypper',
      labelKey: 'development.xget.settings.ecosystem.zypper',
      command: `sudo zypper ar -f ${shellSingleQuote(`${base}/opensuse/`)} xget`,
    },
    {
      id: 'pacman',
      labelKey: 'development.xget.settings.ecosystem.pacman',
      command: writeWithB(
        '/etc/pacman.d/xget-mirrorlist',
        `Server = ${base}/arch/$repo/os/$arch`,
        true,
      ),
    },
    {
      id: 'brew',
      labelKey: 'development.xget.settings.ecosystem.brew',
      command: `export HOMEBREW_API_DOMAIN=${shellSingleQuote(`${base}/homebrew-api`)} HOMEBREW_BOTTLE_DOMAIN=${shellSingleQuote(`${base}/homebrew-bottles`)}`,
    },
  ]
}
