/** Row shapes and SQL column fragments shared by memo attachment queries. */
import type { MemoAttachment, MemoMediaMetadata, MemoMotionRole, MemoState, MemoVisibility } from '@shared/memos/types'
import type { MemoAttachmentScope } from '@shared/memos/constants'
import type { AttachmentObjectStorage } from '../attachments'

export interface MemoAttachmentRow {
  id: string
  user_id: string
  memo_id: string | null
  filename: string
  mime: string
  size: number
  storage: AttachmentObjectStorage
  storage_key: string
  width: number | null
  height: number | null
  thumbnail_key: string | null
  media_metadata: string | null
  motion_group_id: string | null
  motion_role: string | null
  position: number
  created_at: number
  updated_at: number
}

export interface MemoAttachmentListRow extends MemoAttachmentRow {
  memo_title: string | null
  memo_snippet: string | null
}

export interface MemoAttachmentFileRow extends MemoAttachmentRow {
  memo_visibility: MemoVisibility | null
  memo_state: MemoState | null
  memo_encrypted: number | null
  memo_parent_encrypted: number | null
  memo_deleted: number | null
  memo_parent_deleted: number | null
}

export interface MemoAttachmentMemoSummary {
  id: string
  title: string
  snippet: string
}

export interface MemoAttachmentView extends MemoAttachment {
  memoId: string | null
  memo: MemoAttachmentMemoSummary | null
}

export interface MemoThumbnailInput {
  filename: string
  reportedMime: string
  bytes: Uint8Array
}

export interface SaveMemoAttachmentInput {
  id: string
  userId: string
  memoId: string | null
  filename: string
  reportedMime: string
  bytes: Uint8Array
  thumbnail: MemoThumbnailInput | null
  mediaMetadata: MemoMediaMetadata | null
  motionGroupId: string | null
  motionRole: MemoMotionRole | null
  createdAt: number
}

export interface MemoAttachmentDeleteResult {
  deleted: number
  freedBytes: number
}

export interface MemoAttachmentCursor {
  createdAt: number
  id: string
}

export interface MemoAttachmentListOptions {
  scope: MemoAttachmentScope
  spaceId: string | null
  memoId: string | null
  cursor: MemoAttachmentCursor | null
  limit: number
}

export interface MemoAttachmentListPage {
  rows: MemoAttachmentListRow[]
  nextCursor: MemoAttachmentCursor | null
  summary: MemoAttachmentListSummary
}

export interface MemoAttachmentListSummary {
  totalBytes: number
  unusedBytes: number
  counts: Record<MemoAttachmentScope, number>
}

export interface MemoAttachmentSummaryRow {
  totalBytes: number
  unusedBytes: number
  allCount: number
  mediaCount: number
  audioCount: number
  documentsCount: number
  unusedCount: number
}

export const ATTACHMENT_COLUMNS = `a.id, a.user_id, a.memo_id, a.filename, a.mime, a.size, a.storage,
  a.storage_key, a.width, a.height, a.thumbnail_key, a.media_metadata, a.motion_group_id,
  a.motion_role, a.position, a.created_at, a.updated_at`

export const ATTACHMENT_LIST_COLUMNS = `${ATTACHMENT_COLUMNS}, m.title AS memo_title,
  m.snippet AS memo_snippet`

export const MEMO_FILE_COLUMNS = `${ATTACHMENT_COLUMNS}, m.encrypted AS memo_encrypted,
  parent_memo.encrypted AS memo_parent_encrypted,
  (m.deleted_at IS NOT NULL) AS memo_deleted,
  (parent_memo.deleted_at IS NOT NULL) AS memo_parent_deleted,
  COALESCE(parent_memo.visibility, m.visibility) AS memo_visibility,
  COALESCE(parent_memo.state, m.state) AS memo_state`

export const MEMO_FILE_JOINS = `LEFT JOIN memos_items m ON m.id = a.memo_id AND m.user_id = a.user_id
  LEFT JOIN memos_items parent_memo ON parent_memo.id = m.parent_id AND parent_memo.user_id = a.user_id`
