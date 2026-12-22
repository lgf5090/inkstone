import type { WebsshHost } from './types-hosts'
export interface WebsshSftpEntry {
  name: string
  path: string
  kind: 'file' | 'directory' | 'symlink' | 'socket' | 'block-device' | 'character-device' | 'fifo' | 'unknown'
  /** Bytes, `0` when the server did not report a size. */
  size: number
  /** Unix mtime in seconds, `null` when the server did not report one. */
  mtime: number | null
  /** `ls`-style permission string such as `drwxr-xr-x`. */
  permissions: string
  uid: number | null
  gid: number | null
  owner: string
  group: string
  longname: string
}

export interface WebsshSftpStatResponse {
  entry: WebsshSftpEntry
}

export interface WebsshSftpListing {
  path: string
  entries: WebsshSftpEntry[]
}

export interface WebsshSftpUploadCreated {
  transferId: string
  size: number
  /** The largest block the chunk route accepts, in bytes. */
  chunkSize: number
}

export interface WebsshSftpUploadStatus {
  transferId: string
  received: number
  size: number
}

export interface WebsshSftpMutationResult {
  ok: true
}

export interface WebsshForwardRule {
  id: string
  name: string
  hostId: string
  targetHost: string
  targetPort: number
  mode: 'trusted'
  createdAt: number
  updatedAt: number
}

export interface WebsshForwardRuleListResponse {
  items: WebsshForwardRule[]
}

export interface WebsshForwardGrant {
  token: string
  sessionId: string
  hostId: string
  targetHost: string
  targetPort: number
  url: string
  createdAt: number
  expiresAt: number
  requests: number
}

export interface WebsshForwardStatusResponse {
  grants: WebsshForwardGrant[]
}

export interface WebsshSnippet {
  id: string
  title: string
  command: string
  description: string
  tags: string[]
  shell: string
  favorite: boolean
  sortOrder: number
  createdAt: number
  updatedAt: number
  lastUsedAt: number | null
}

export interface WebsshSnippetListResponse {
  items: WebsshSnippet[]
  total: number
  page: number
  pageSize: number
}

export interface WebsshImportCandidate {
  name: string
  host: string
  port: number
  username: string
  tags: string[]
  provider: string
  issues: string[]
}

export interface WebsshImportPreview {
  format: 'ssh-config' | 'csv'
  candidates: WebsshImportCandidate[]
  rejected: number
}

export interface WebsshImportCommitResult {
  created: WebsshHost[]
  skipped: Array<{ name: string; reason: string }>
}
