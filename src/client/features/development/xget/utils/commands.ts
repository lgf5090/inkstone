import { XGET_PLATFORMS, xgetPathPrefix, type XgetPlatform } from '@shared/development/xget/catalog'
import {
  applyXgetPathTransform,
  stripXgetPathTransform,
} from '@shared/development/xget/path-transforms'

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

export function buildCommands(
  acceleratedUrl: string,
  platformKey: string,
  options: CommandOptions = {},
): { name: string; command: string }[] {
  const commands: { name: string; command: string }[] = []
  const header = options.token ? 'X-Xget-Token: <token>' : ''
  if (GIT_PLATFORMS.has(platformKey) && isRepoRoot(acceleratedUrl, platformKey)) {
    const cloneUrl = acceleratedUrl.replace(/\/+$/, '').replace(/\.git$/, '')
    const config = options.token ? `-c http.extraHeader="${header}" ` : ''
    commands.push({ name: 'git clone', command: `git ${config}clone ${cloneUrl}.git` })
  }
  commands.push({
    name: 'wget',
    command: options.token
      ? `wget -c --header="${header}" "${acceleratedUrl}"`
      : `wget -c "${acceleratedUrl}"`,
  })
  commands.push({
    name: 'curl',
    command: options.token
      ? `curl -L -O -H "${header}" "${acceleratedUrl}"`
      : `curl -L -O "${acceleratedUrl}"`,
  })
  commands.push({
    name: 'aria2',
    command: options.token
      ? `aria2c -x 16 -s 16 --header="${header}" "${acceleratedUrl}"`
      : `aria2c -x 16 -s 16 "${acceleratedUrl}"`,
  })
  return commands
}

export function buildEcosystemCommands(
  proxyBase: string,
  options: CommandOptions = {},
): { name: string; command: string }[] {
  const base = proxyBase.replace(/\/+$/, '')
  const gitConfig = `git config --global url."${base}/gh/".insteadOf "https://github.com/"`
  return [
    { name: 'pip', command: `pip config set global.index-url ${base}/pypi/simple/` },
    { name: 'npm', command: `npm config set registry ${base}/npm/` },
    {
      name: 'git',
      command: options.token
        ? `git config --global http.extraHeader "X-Xget-Token: <token>" && ${gitConfig}`
        : gitConfig,
    },
    { name: 'HF', command: `export HF_ENDPOINT='${base}/hf'` },
    { name: 'conda', command: `conda config --set channel_alias ${base}/conda/community` },
    { name: 'Go', command: `go env -w GOPROXY=${base}/golang,direct` },
  ]
}
