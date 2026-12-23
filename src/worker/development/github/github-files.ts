import { GITHUB_DETAIL_TIMEOUT_MS, MAX_GITHUB_TEXT_BYTES, MAX_REPO_FILE_BYTES, MAX_REPO_TREE_BYTES, MAX_REPO_TREE_ENTRIES } from '@shared/development/github/limits'
import type { GithubRepoFile, GithubRepoTree, GithubTreeEntry } from '@shared/development/github/types'
import { readNullableHttpUrl } from '@shared/development/github/url'
import { normalizeGithubRepoPath } from '@shared/development/github/validation'
import { ApiError } from '../../lib/errors'
import { githubJson } from './github-http'
import { parseRepoFullName } from './github-repos'

const TREE_PATH_MAX = 1024

function requireRepo(repo: string): { owner: string; name: string } {
  const parsed = parseRepoFullName(repo)
  if (!parsed) throw ApiError.badRequest('A repository must be named owner/name')
  return parsed
}

function normalizeTreeEntry(value: unknown): GithubTreeEntry | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.path !== 'string' || record.path.length === 0 || record.path.length > TREE_PATH_MAX) return null
  if (record.path.startsWith('/') || record.path.split('/').some((segment) => segment === '.' || segment === '..')) return null
  if (record.type !== 'blob' && record.type !== 'tree' && record.type !== 'commit') return null
  const sha = typeof record.sha === 'string' ? record.sha.slice(0, 80) : ''
  const size = typeof record.size === 'number' && Number.isFinite(record.size) && record.size >= 0 ? Math.trunc(record.size) : null
  return { path: record.path, type: record.type, size, sha }
}

export async function fetchRepositoryTree(
  repo: string,
  ref: string,
  path: string | undefined,
  token: string | null,
): Promise<GithubRepoTree> {
  const parsed = requireRepo(repo)
  const normalizedPath = path === undefined || path === '' ? null : normalizeGithubRepoPath(path)
  if (path !== undefined && path !== '' && !normalizedPath) throw ApiError.badRequest('Invalid repository path')
  const encodedRef = encodeURIComponent(ref.trim() || 'HEAD')
  const { data } = await githubJson<{ tree?: unknown; truncated?: unknown }>(
    `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}/git/trees/${encodedRef}?recursive=1`,
    { token, timeoutMs: GITHUB_DETAIL_TIMEOUT_MS, maxBytes: MAX_REPO_TREE_BYTES },
  )
  const rawEntries = Array.isArray(data?.tree) ? data.tree : []
  const prefix = normalizedPath ? `${normalizedPath}/` : ''
  const entries: GithubTreeEntry[] = []
  for (const raw of rawEntries) {
    const entry = normalizeTreeEntry(raw)
    if (!entry) continue
    if (normalizedPath) {
      if (!entry.path.startsWith(prefix)) continue
      entries.push({ ...entry, path: entry.path.slice(prefix.length) })
    } else {
      entries.push(entry)
    }
  }
  const total = entries.length
  return {
    ref: ref.trim() || 'HEAD',
    entries: entries.slice(0, MAX_REPO_TREE_ENTRIES),
    truncated: Boolean(data?.truncated) || total > MAX_REPO_TREE_ENTRIES,
    total,
  }
}

function decodeBase64(value: string): Uint8Array | null {
  const clean = value.replace(/\s+/g, '')
  if (clean.length === 0) return new Uint8Array()
  try {
    const binary = atob(clean)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return null
  }
}

export async function fetchRepositoryFile(
  repo: string,
  ref: string | undefined,
  path: string,
  token: string | null,
): Promise<GithubRepoFile> {
  const parsed = requireRepo(repo)
  const normalizedPath = normalizeGithubRepoPath(path)
  if (!normalizedPath) throw ApiError.badRequest('Invalid repository path')
  const encodedPath = normalizedPath.split('/').map((segment) => encodeURIComponent(segment)).join('/')
  const refQuery = ref?.trim() ? `?ref=${encodeURIComponent(ref.trim())}` : ''
  const { data } = await githubJson<unknown>(
    `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}/contents/${encodedPath}${refQuery}`,
    { token, timeoutMs: GITHUB_DETAIL_TIMEOUT_MS, maxBytes: MAX_GITHUB_TEXT_BYTES },
  )
  if (Array.isArray(data)) throw ApiError.badRequest('Repository path is a directory')
  if (!data || typeof data !== 'object') throw new ApiError(502, 'github_upstream', 'GitHub returned an invalid file payload')
  const record = data as Record<string, unknown>
  if (record.type !== 'file') throw ApiError.badRequest('Repository path is not a file')
  const size = typeof record.size === 'number' && Number.isFinite(record.size) && record.size >= 0 ? Math.trunc(record.size) : 0
  const sha = typeof record.sha === 'string' ? record.sha.slice(0, 80) : null
  const htmlUrl = readNullableHttpUrl(record.html_url, 2048)
  const downloadUrl = readNullableHttpUrl(record.download_url, 2048)
  const base = {
    path: normalizedPath,
    name: typeof record.name === 'string' && record.name.length <= 255 ? record.name : normalizedPath.split('/').at(-1) ?? normalizedPath,
    size,
    sha,
    htmlUrl,
    downloadUrl,
  }
  if (size > MAX_REPO_FILE_BYTES || typeof record.content !== 'string' || record.content.length === 0) {
    return { ...base, encoding: 'too_large', content: null }
  }
  const bytes = decodeBase64(record.content)
  if (!bytes) throw new ApiError(502, 'github_upstream', 'GitHub returned invalid file content')
  if (bytes.length > MAX_REPO_FILE_BYTES) return { ...base, size: bytes.length, encoding: 'too_large', content: null }
  if (bytes.includes(0)) return { ...base, encoding: 'binary', content: null }
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
    return { ...base, size: bytes.length, encoding: 'utf8', content }
  } catch {
    return { ...base, encoding: 'binary', content: null }
  }
}