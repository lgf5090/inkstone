// Derived from Xget (AGPL-3.0-only) src/utils/validation.js, via mpages functions/_lib/development/xget, with Inkstone adaptations.
import { XGET_KNOWN_METHODS } from '@shared/development/xget/constants'
import {
  xgetPlatformForPath,
  xgetRegistryPlatformForPath,
  xgetRegistryPlatformForV2Path,
} from '@shared/development/xget/catalog'
import type { XgetConfig } from '../config'
import { isAIInferenceRequest } from '../protocols/ai'
import { isGitLFSRequest, isGitRequest } from '../protocols/git'
import { isHuggingFaceAPIRequest } from '../protocols/huggingface'

const GIT_PLATFORMS = new Set(['gh', 'gist', 'gl', 'gitea', 'codeberg'])

function platformKeyForUrl(url: URL): string | null {
  const direct = xgetPlatformForPath(url.pathname)
  if (direct) return direct
  if (url.pathname.startsWith('/v2/cr/')) return xgetPlatformForPath(url.pathname.slice(3))
  return null
}

export interface RequestTraits {
  isAI: boolean
  isDocker: boolean
  isGit: boolean
  isGitLFS: boolean
  isHF: boolean
}

export function getRequestTraits(request: Request, url: URL): RequestTraits {
  const platform = platformKeyForUrl(url)
  const isGitPlatform = platform !== null && GIT_PLATFORMS.has(platform)
  return {
    isAI: platform !== null && platform.startsWith('ip-') && isAIInferenceRequest(request, url),
    isDocker: isDockerRequest(request, url),
    isGit: isGitPlatform && isGitRequest(request, url),
    isGitLFS: isGitPlatform && isGitLFSRequest(request, url),
    isHF: platform === 'hf' && isHuggingFaceAPIRequest(request, url),
  }
}

export function isProtocolRequest(traits: RequestTraits): boolean {
  return traits.isGit || traits.isGitLFS || traits.isDocker || traits.isAI || traits.isHF
}

function isDockerRequest(request: Request, url: URL): boolean {
  void request
  const { pathname } = url

  if (pathname === '/v2' || pathname === '/v2/' || pathname.startsWith('/v2/')) return true
  if (!xgetRegistryPlatformForPath(pathname)) return false
  return Boolean(xgetRegistryPlatformForV2Path(pathname))
}

function decodePathnameForValidation(pathname: string): { ok: true; value: string } | { ok: false } {
  let decoded = pathname
  for (let i = 0; i < 2; i++) {
    if (!/%[0-9a-fA-F]{2}/.test(decoded)) break
    try {
      decoded = decodeURIComponent(decoded)
    } catch {
      return { ok: false }
    }
  }
  return { ok: true, value: decoded }
}

function hasPathTraversal(pathname: string): boolean {
  const decodedResult = decodePathnameForValidation(pathname)
  if (!decodedResult.ok) return true
  const decoded = decodedResult.value.replace(/\\/g, '/')
  return /(^|\/)\.\.(\/|$)/.test(decoded)
}

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 31 || code === 127) return true
  }
  return false
}

export interface ValidationResult {
  valid: boolean
  error?: string
  status?: number
}

const PROTOCOL_METHODS: string[] = [...XGET_KNOWN_METHODS]
const READ_METHODS = ['GET', 'HEAD']
const READ_WRITE_METHODS = ['GET', 'HEAD', 'POST']

function protocolAllowedMethods(url: URL, traits: RequestTraits): string[] | null {
  if (traits.isDocker) {
    if (url.pathname === '/v2' || url.pathname === '/v2/' || url.pathname.endsWith('/v2/auth')) {
      return READ_METHODS
    }
    return PROTOCOL_METHODS
  }
  if (traits.isGitLFS) {
    return url.pathname.includes('/objects/batch') || url.pathname.includes('/info/lfs')
      ? READ_WRITE_METHODS
      : READ_METHODS
  }
  if (traits.isGit) {
    if (url.pathname.endsWith('/git-upload-pack') || url.pathname.endsWith('/git-receive-pack')) {
      return ['POST']
    }
    return READ_METHODS
  }
  if (traits.isAI || traits.isHF) return READ_WRITE_METHODS
  return null
}

export function getAllowedMethods(
  request: Request,
  url: URL,
  config: XgetConfig,
  traits: RequestTraits = getRequestTraits(request, url),
): string[] {
  const configured = config.SECURITY.ALLOWED_METHODS
  const protocolMethods = protocolAllowedMethods(url, traits)
  if (!protocolMethods || !config.PROTOCOL_OVERRIDE_METHODS) return configured
  return Array.from(new Set([...configured, ...protocolMethods]))
}

export function validateRequest(
  request: Request,
  url: URL,
  config: XgetConfig,
  traits: RequestTraits = getRequestTraits(request, url),
): ValidationResult {
  const allowedMethods = getAllowedMethods(request, url, config, traits)

  if (!allowedMethods.includes(request.method)) {
    return { valid: false, error: 'Method not allowed', status: 405 }
  }

  if (url.pathname.length > config.SECURITY.MAX_PATH_LENGTH) {
    return { valid: false, error: 'Path too long', status: 414 }
  }

  const rawPathname = request.url.startsWith(url.origin)
    ? request.url
        .slice(url.origin.length)
        .split('?')[0]
        .split('#')[0]
        .replace(/\\/g, '/')
    : url.pathname

  if (/(^|\/)\.\.(\/|$)/.test(rawPathname)) {
    return { valid: false, error: 'Invalid path', status: 400 }
  }

  if (hasAsciiControlChars(url.pathname)) {
    return { valid: false, error: 'Invalid path', status: 400 }
  }

  if (hasPathTraversal(url.pathname)) {
    return { valid: false, error: 'Invalid path', status: 400 }
  }

  return { valid: true }
}
