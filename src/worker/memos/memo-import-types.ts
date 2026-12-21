/** Memo import session records, error types and issue logging. */
import { MEMO_IMPORT_COMMIT_LEASE_MS, MEMO_IMPORT_SESSION_TTL_MS } from '@shared/memos/constants'
import { MEMO_IMPORT_ARCHIVE_MAX_BYTES, type MemoExportManifest } from '@shared/memos/export'
import type { MemoImportConflictPolicy, MemoImportIssue, MemoLocation, MemoSource, MemoState, MemoVisibility } from '@shared/memos/types'
import { type AttachmentObjectStorage } from '../attachments'
export const ARCHIVE_MAX_BYTES = MEMO_IMPORT_ARCHIVE_MAX_BYTES

export const RATIO_FLOOR_BYTES = 64 * 1024

export const MAX_ISSUES = 100

export const SESSION_ID_ATTEMPTS = 5

export const ID_ATTEMPTS = 5

export const LOOKUP_CHUNK = 90

export const STATEMENT_CHUNK = 90

export const SESSION_TTL_SECONDS = MEMO_IMPORT_SESSION_TTL_MS / 1000

export const COMMIT_LEASE_SECONDS = MEMO_IMPORT_COMMIT_LEASE_MS / 1000

export const MAX_ATTACHMENT_SAVES_PER_COMMIT = 8

export const IMPORT_SESSION_COLUMNS = `id, user_id, filename, total_size, received, storage_key, created_at, expires_at,
  status, cursor, state_json, commit_expires_at`

export const RECORD_NAME_PATTERN = /^memos\/([^/]+)\.json$/

export const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

export type MemoImportErrorCode =
  | 'memo_import_invalid'
  | 'memo_import_too_large'
  | 'memo_import_conflict'
  | 'storage_unavailable'

export class MemoImportError extends Error {
  constructor(
    readonly status: 400 | 409 | 413 | 503,
    readonly code: MemoImportErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'MemoImportError'
  }
}

export interface ImportSessionRow {
  id: string
  user_id: string
  filename: string
  total_size: number
  received: number
  storage_key: string
  created_at: number
  expires_at: number
  status: 'uploading' | 'committing' | 'completed'
  cursor: number
  state_json: string
  commit_expires_at: number
}

export interface MemoRowInfo {
  id: string
  user_id: string
  parent_id: string | null
  state: MemoState
  rev: number
}

export interface AttachmentRowInfo {
  id: string
  user_id: string
  memo_id: string | null
  filename: string
  mime: string
  size: number
  storage: AttachmentObjectStorage
  storage_key: string
}

export interface ImportedAttachment {
  uid: string
  filename: string
  mime: string
  size: number
  createTime: number
  sha256: string | null
  bytes: Uint8Array | null
  external: boolean
}

export interface ImportedMemo {
  uid: string
  createTime: number
  updateTime: number
  state: MemoState
  visibility: MemoVisibility
  pinned: boolean
  contentPath: string
  content: string
  contentCipher: string | null
  encrypted: boolean
  tags: string[]
  source: MemoSource
  location: MemoLocation | null
  space: { uid: string; title: string | null } | null
  parent: string | null
  relations: string[]
  attachments: ImportedAttachment[]
}

export interface ParsedArchive {
  manifest: MemoExportManifest
  memos: ImportedMemo[]
  attachmentCount: number
  warnings: IssueLog
}

export interface ImportedTarget {
  id: string
  state: MemoState
  parentId: string | null
}

export interface PreparedAttachments {
  ids: string[]
  createdIds: string[]
  failure: MemoImportIssue | null
}

export interface IssueLogState {
  items: MemoImportIssue[]
  dropped: number
}

export interface PendingImport {
  uid: string
  action: 'create' | 'replace'
  targetId: string
  baseRev: number | null
  parentId: string | null
  spaceId: string | null
  attachmentIndex: number
  attachmentIds: Array<string | null>
  createdIds: string[]
}

export interface ImportProgressState {
  created: number
  updated: number
  skipped: number
  failed: number
  failures: IssueLogState
  warnings: IssueLogState
  targets: Record<string, ImportedTarget>
  relationModes: Record<string, 'replace' | 'append'>
  spaces: Record<string, string>
  relationOffset: number
  total: number
  policy: MemoImportConflictPolicy
  pending: PendingImport | null
}

export class IssueLog {
  private readonly items: MemoImportIssue[]
  private dropped: number
  private readonly keys = new Set<string>()

  constructor(state?: IssueLogState) {
    this.items = state ? [...state.items] : []
    this.dropped = state?.dropped ?? 0
    for (const issue of this.items) this.keys.add(issueKey(issue))
  }

  add(issue: MemoImportIssue): void {
    const key = issueKey(issue)
    if (this.keys.has(key)) return
    this.keys.add(key)
    if (this.items.length < MAX_ISSUES) this.items.push(issue)
    else this.dropped += 1
  }

  snapshot(): IssueLogState {
    return { items: [...this.items], dropped: this.dropped }
  }

  finish(): MemoImportIssue[] {
    if (!this.dropped) return [...this.items]
    return [
      ...this.items,
      { code: 'too_many_issues', message: `${this.dropped} more issues were not listed` },
    ]
  }
}

export function issueKey(issue: MemoImportIssue): string {
  return JSON.stringify([issue.code, issue.path ?? '', issue.message])
}
