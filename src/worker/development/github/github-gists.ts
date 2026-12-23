import {
  GITHUB_TIMEOUT_MS,
  GITHUB_WRITE_TIMEOUT_MS,
  MAX_GIST_DETAIL_BYTES,
  MAX_GIST_FILES,
  MAX_GIST_FILENAME,
  MAX_GIST_FILE_BYTES,
  MAX_GIST_TOTAL_CONTENT_BYTES,
} from '@shared/development/github/limits'
import type { GistFile, GistFilesPatch, GistItem, GistListResult, GithubGistRevision } from '@shared/development/github/types'
import { utf8ByteLength } from '@shared/text-utils'
import { ApiError } from '../../lib/errors'
import { githubJson } from './github-http'
import { readHttpUrl } from '@shared/development/github/url'
import { isGithubUsername as sharedIsGithubUsername, isValidGistFilename } from '@shared/development/github/validation'

const GIST_ID_PATTERN = /^[a-f0-9]{8,64}$/

export type GistListType = 'public' | 'mine' | 'user'

export interface GistUploadFile {
  filename: string
  content: string
}

export interface GistListOptions {
  page: number
  perPage: number
  username?: string | null
  token?: string | null
  fallbackToken?: string | null
}

export function isGistId(value: string): boolean {
  return GIST_ID_PATTERN.test(value)
}

export function isGithubUsername(value: string): boolean {
  return sharedIsGithubUsername(value)
}

export function truncateUtf8Bytes(value: string, maxBytes: number): { content: string; truncated: boolean } {
  if (utf8ByteLength(value) <= maxBytes) return { content: value, truncated: false }
  let low = 0
  let high = value.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (utf8ByteLength(value.slice(0, mid)) <= maxBytes) low = mid
    else high = mid - 1
  }
  return { content: value.slice(0, low), truncated: true }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readString(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.slice(0, maxLength) : ''
}

function readNullableString(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' ? value.slice(0, maxLength) : null
}

function readNumber(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0
}

function normalizeFile(value: unknown): GistFile {
  const raw = isRecord(value) ? value : {}
  const original = typeof raw.content === 'string' ? raw.content : ''
  const { content, truncated } = truncateUtf8Bytes(original, MAX_GIST_FILE_BYTES)
  return {
    filename: readString(raw.filename, MAX_GIST_FILENAME),
    language: readNullableString(raw.language, 100),
    content,
    size: readNumber(raw.size),
    truncated: raw.truncated === true || truncated,
  }
}

export function normalizeGist(value: unknown): GistItem {
  const raw = isRecord(value) ? value : {}
  const filesRaw = isRecord(raw.files) ? raw.files : {}
  const fileCount = Object.keys(filesRaw).length
  const files = Object.values(filesRaw)
    .map((file) => normalizeFile(file))
    .filter((file) => file.filename.length > 0)
    .slice(0, MAX_GIST_FILES)
  const ownerRaw = isRecord(raw.owner) ? raw.owner : null
  return {
    id: readString(raw.id, 100),
    description: readString(raw.description, 8000),
    url: readHttpUrl(raw.html_url, 2048),
    isPublic: raw.public !== false,
    owner: ownerRaw
      ? {
          login: readString(ownerRaw.login, 100),
          avatarUrl: readHttpUrl(ownerRaw.avatar_url, 2048),
        }
      : null,
    files,
    fileCount,
    truncated: raw.truncated === true || fileCount > MAX_GIST_FILES || files.some((file) => file.truncated),
    createdAt: readString(raw.created_at, 64),
    updatedAt: readString(raw.updated_at, 64),
  }
}

function hasNextPage(link: string | null): boolean {
  return link !== null && link.includes('rel="next"')
}

export async function listGithubGists(
  type: GistListType,
  options: GistListOptions,
): Promise<GistListResult> {
  const page = options.page
  const perPage = options.perPage
  const query = `per_page=${perPage}&page=${page}`
  let path: string
  let token: string | null = options.token ?? null
  if (type === 'public') {
    path = `/gists/public?${query}`
    token = options.token ?? options.fallbackToken ?? null
  } else if (type === 'mine') {
    if (!token) {
      throw new ApiError(400, 'github_token_required', 'Add a GitHub account before viewing your gists')
    }
    path = `/gists?${query}`
  } else {
    const username = options.username?.trim() ?? ''
    if (!isGithubUsername(username)) {
      throw ApiError.badRequest('A valid GitHub username is required')
    }
    if (token) {
      path = `/gists?${query}`
    } else {
      token = options.fallbackToken ?? null
      path = `/users/${encodeURIComponent(username)}/gists?${query}`
    }
  }
  let data: unknown[] = []
  let link: string | null = null
  let fallback = false
  try {
    const response = await githubJson<unknown[]>(path, {
      token,
      timeoutMs: GITHUB_TIMEOUT_MS,
      maxBytes: MAX_GIST_DETAIL_BYTES,
    })
    data = response.data
    link = response.link
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'github_upstream' || !error.message.includes('too much data') || perPage > 10) {
      throw error
    }
    const basePath = path.split('?')[0]!
    const start = (page - 1) * perPage
    fallback = true
    for (let offset = 0; offset < perPage; offset += 1) {
      const oneQuery = `per_page=1&page=${start + offset + 1}`
      const response = await githubJson<unknown[]>(`${basePath}?${oneQuery}`, {
        token,
        timeoutMs: GITHUB_TIMEOUT_MS,
        maxBytes: MAX_GIST_DETAIL_BYTES,
      })
      const rows = Array.isArray(response.data) ? response.data : []
      data.push(...rows)
      if (rows.length === 0) break
    }
  }
  const items = Array.isArray(data) ? data.map((item) => normalizeGist(item)) : []
  return { items, page, perPage, hasNext: fallback ? items.length === perPage : hasNextPage(link) }
}

export async function fetchGistDetail(
  gistId: string,
  token?: string | null,
): Promise<GistItem> {
  if (!isGistId(gistId)) throw ApiError.badRequest('A GitHub gist id must be hexadecimal')
  const { data } = await githubJson<unknown>(`/gists/${encodeURIComponent(gistId)}`, {
    token,
    timeoutMs: GITHUB_TIMEOUT_MS,
    maxBytes: MAX_GIST_DETAIL_BYTES,
  })
  const gist = normalizeGist(data)
  if (gist.truncated) {
    throw new ApiError(413, 'gist_truncated', 'The gist is truncated by GitHub and cannot be saved completely')
  }
  return gist
}

const GIST_REVISION_PATTERN = /^[a-f0-9]{7,64}$/

export function isGistRevision(value: string): boolean {
  return GIST_REVISION_PATTERN.test(value)
}

export async function listGithubGistRevisions(
  gistId: string,
  token?: string | null,
): Promise<GithubGistRevision[]> {
  if (!isGistId(gistId)) throw ApiError.badRequest('A GitHub gist id must be hexadecimal')
  const { data } = await githubJson<unknown>(`/gists/${encodeURIComponent(gistId)}/commits`, {
    token,
    timeoutMs: GITHUB_TIMEOUT_MS,
    maxBytes: MAX_GIST_DETAIL_BYTES,
  })
  const rows = Array.isArray(data) ? data : []
  return rows.slice(0, 50).flatMap((row) => {
    if (!isRecord(row)) return []
    const version = readString(row.version, 64).toLowerCase()
    if (!GIST_REVISION_PATTERN.test(version)) return []
    const user = isRecord(row.user) ? row.user : null
    const changes = isRecord(row.change_status) ? row.change_status : null
    return [{
      version,
      url: readHttpUrl(row.url, 2048),
      committedAt: readString(row.committed_at, 64),
      authorLogin: user ? readString(user.login, 100) : '',
      authorAvatarUrl: user ? readHttpUrl(user.avatar_url, 2048) : '',
      additions: changes ? readNumber(changes.additions) : 0,
      deletions: changes ? readNumber(changes.deletions) : 0,
      total: changes ? readNumber(changes.total) : 0,
    }]
  })
}

export async function fetchGithubGistRevision(
  gistId: string,
  revision: string,
  token?: string | null,
): Promise<GistItem> {
  if (!isGistId(gistId)) throw ApiError.badRequest('A GitHub gist id must be hexadecimal')
  const sha = revision.trim().toLowerCase()
  if (!isGistRevision(sha)) throw ApiError.badRequest('A GitHub gist revision must be hexadecimal')
  const { data } = await githubJson<unknown>(`/gists/${encodeURIComponent(gistId)}/${encodeURIComponent(sha)}`, {
    token,
    timeoutMs: GITHUB_TIMEOUT_MS,
    maxBytes: MAX_GIST_DETAIL_BYTES,
  })
  const gist = normalizeGist(data)
  if (gist.truncated) {
    throw new ApiError(413, 'gist_truncated', 'The gist revision is truncated by GitHub and cannot be previewed completely')
  }
  return gist
}

function assertGistFilename(filename: string): void {
  if (!filename) throw ApiError.badRequest('A gist file name cannot be blank')
  if (filename.length > MAX_GIST_FILENAME) {
    throw ApiError.badRequest(`A gist file name is limited to ${MAX_GIST_FILENAME} characters`)
  }
  if (!isValidGistFilename(filename)) {
    throw ApiError.badRequest('A gist file name cannot contain slashes or control characters')
  }
}

export function gistFilesPayload(
  files: readonly GistUploadFile[],
): Record<string, { content: string }> {
  if (files.length === 0) throw ApiError.badRequest('At least one file is required')
  if (files.length > MAX_GIST_FILES) {
    throw ApiError.badRequest(`A gist is limited to ${MAX_GIST_FILES} files`)
  }
  const payload: Record<string, { content: string }> = Object.create(null) as Record<
    string,
    { content: string }
  >
  let total = 0
  for (const file of files) {
    const filename = file.filename.trim()
    assertGistFilename(filename)
    if (Object.prototype.hasOwnProperty.call(payload, filename)) {
      throw ApiError.badRequest('Gist file names must be unique')
    }
    const size = utf8ByteLength(file.content)
    if (size > MAX_GIST_FILE_BYTES) {
      throw ApiError.tooLarge(`A gist file is limited to ${MAX_GIST_FILE_BYTES} bytes`)
    }
    total += size
    if (total > MAX_GIST_TOTAL_CONTENT_BYTES) {
      throw ApiError.tooLarge(
        `Gist content is limited to ${MAX_GIST_TOTAL_CONTENT_BYTES} bytes in total`,
      )
    }
    payload[filename] = { content: file.content }
  }
  return payload
}

export function normalizeGistFilesPatch(files: GistFilesPatch): GistFilesPatch {
  const entries = Object.entries(files)
  if (entries.length === 0) throw ApiError.badRequest('At least one file change is required')
  if (entries.length > MAX_GIST_FILES * 2) {
    throw ApiError.badRequest(`A gist is limited to ${MAX_GIST_FILES} files`)
  }
  const patch: GistFilesPatch = Object.create(null) as GistFilesPatch
  let total = 0
  for (const [rawName, value] of entries) {
    const filename = rawName.trim()
    assertGistFilename(filename)
    if (Object.prototype.hasOwnProperty.call(patch, filename)) {
      throw ApiError.badRequest('Gist file names must be unique')
    }
    if (value === null) {
      patch[filename] = null
      continue
    }
    if (value.filename !== undefined) assertGistFilename(value.filename.trim())
    const size = utf8ByteLength(value.content)
    if (size > MAX_GIST_FILE_BYTES) {
      throw ApiError.tooLarge(`A gist file is limited to ${MAX_GIST_FILE_BYTES} bytes`)
    }
    total += size
    if (total > MAX_GIST_TOTAL_CONTENT_BYTES) {
      throw ApiError.tooLarge(
        `Gist content is limited to ${MAX_GIST_TOTAL_CONTENT_BYTES} bytes in total`,
      )
    }
    patch[filename] = value.filename === undefined
      ? { content: value.content }
      : { filename: value.filename.trim(), content: value.content }
  }
  return patch
}

export async function createGithubGist(
  input: { description: string; isPublic: boolean; files: readonly GistUploadFile[] },
  token: string,
): Promise<GistItem> {
  const files = gistFilesPayload(input.files)
  const { data } = await githubJson<unknown>('/gists', {
    token,
    method: 'POST',
    body: {
      description: input.description,
      public: input.isPublic,
      files,
    },
    timeoutMs: GITHUB_WRITE_TIMEOUT_MS,
  })
  return normalizeGist(data)
}

export async function updateGithubGist(
  gistId: string,
  input: { description?: string; files?: GistFilesPatch },
  token: string,
): Promise<GistItem> {
  if (!isGistId(gistId)) throw ApiError.badRequest('A GitHub gist id must be hexadecimal')
  if (input.description === undefined && input.files === undefined) {
    throw ApiError.badRequest('Nothing to update')
  }
  const body: Record<string, unknown> = {}
  if (input.description !== undefined) body.description = input.description
  if (input.files !== undefined) body.files = normalizeGistFilesPatch(input.files)
  const { data } = await githubJson<unknown>(`/gists/${encodeURIComponent(gistId)}`, {
    token,
    method: 'PATCH',
    body,
    timeoutMs: GITHUB_WRITE_TIMEOUT_MS,
  })
  return normalizeGist(data)
}

export async function deleteGithubGist(gistId: string, token: string): Promise<void> {
  if (!isGistId(gistId)) throw ApiError.badRequest('A GitHub gist id must be hexadecimal')
  await githubJson<unknown>(`/gists/${encodeURIComponent(gistId)}`, {
    token,
    method: 'DELETE',
    timeoutMs: GITHUB_WRITE_TIMEOUT_MS,
  })
}
