/** Note, folder, tag, attachment and note-API contracts. */
export interface DateRangeFilter {
  start: string
  end: string
}

export interface NoteSummary {
  id: string
  title: string
  excerpt: string
  /**
   * True when `title` and `content` are client-sealed envelopes rather than readable text.
   *
   * The server sets this on every row it sends; it is optional because a shell snapshot persisted
   * before locks existed has no such key, and an absent value means the ordinary plaintext note.
   * Search, AI indexing, shares and the assistant stop reading the note while it is true.
   */
  isEncrypted?: boolean
  folderId: string | null
  tags: string[]
  isPinned: boolean
  isStarred: boolean
  isArchived: boolean
  wordCount: number
  charCount: number
  rev: number
  position: number
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export interface Note extends NoteSummary {
  content: string
}

export interface Folder {
  id: string
  parentId: string | null
  name: string
  icon: string | null
  color: string | null
  position: number
  createdAt: number
  updatedAt: number

  noteCount?: number
}

export interface Tag {
  id: string
  name: string
  color: string | null
  isPinned?: boolean
  count: number
  createdAt: number
}

export interface NoteVersionMeta {
  id: string
  noteId: string
  title: string
  size: number
  createdAt: number
}

export interface NoteVersion extends NoteVersionMeta {
  content: string
}

export interface Backlink {
  id: string
  title: string
  context: string
}

export type NoteAttachmentEncryption = 'none' | 'note-lock-v1'

export interface Attachment {
  id: string
  noteId: string | null
  filename: string
  mime: string
  size: number
  width: number | null
  height: number | null
  url: string
  createdAt: number
  encryption?: NoteAttachmentEncryption
  plaintextSize?: number
  sha256?: string
}

export interface AttachmentWithUsage extends Attachment {
  references: number
}

export type ViewKind =
  | 'all'
  | 'blog'
  | 'recent'
  | 'starred'
  | 'pinned'
  | 'unfiled'
  | 'untagged'
  | 'archived'
  | 'trash'
  | 'folder'
  | 'tag'

/** Which panel the sidebar's tab strip is showing. One panel owns the full height. */
export type SidebarTab = 'library' | 'tags' | 'recent' | 'graph' | 'backlinks' | 'outlinks' | 'history' | 'bookmarks'

export type BookmarkKind = 'note' | 'folder' | 'heading' | 'block' | 'search' | 'graph'

export interface NoteBookmark {
  id: string
  kind: BookmarkKind
  ref: string
  title: string
  groupName: string
  orderKey: string
  createdAt: number
  available: boolean
}

export type SortKey = 'updated' | 'created' | 'title'

export type SortOrder = 'asc' | 'desc'

export interface ListNotesQuery {
  view?: ViewKind
  folderId?: string
  tag?: string
  sort?: SortKey
  order?: SortOrder
  limit?: number
  cursor?: string
}

export interface ListNotesResponse {
  notes: NoteSummary[]
  nextCursor: string | null
  /** Only computed on the first page of a listing; later keyset pages return null. */
  total: number | null
}

export interface CreateNoteBody {
  id?: string
  title?: string
  content?: string
  folderId?: string | null
  isStarred?: boolean
  isPinned?: boolean
}

export interface PatchNoteBody {
  rev: number
  title?: string
  content?: string
  folderId?: string | null
  isPinned?: boolean
  isStarred?: boolean
  isArchived?: boolean
  /**
   * The client sealed (true) or opened (false) this note's title and content.
   *
   * When true the server stores the two strings as ciphertext envelopes and strips every index and
   * public projection that would have exposed the text; when false the strings are plaintext again
   * and the ordinary derivation resumes. Absent on an encrypted note refuses a plaintext write.
   */
  isEncrypted?: boolean

  quiet?: boolean
  preserveVersion?: boolean
}

export interface NoteWebhook {
  id: string
  title: string
  url: string
  events: string[]
  enabled: boolean
  createdAt: number
  updatedAt: number
  pending: number
  lastError: string
}

export interface NoteWebhookCreateResult {
  webhook: NoteWebhook
  signingSecret: string
}

export interface NotePropertyTableSort {
  key: string
  dir: 'asc' | 'desc'
}

export interface NotePropertyTableRow {
  note: NoteSummary
  properties: Record<string, unknown>
}

export interface NotePropertyTablePage {
  rows: NotePropertyTableRow[]
  nextCursor: string | null
}

export type NoteViewFilterOp =
  | 'eq' | 'neq' | 'contains' | 'startsWith' | 'gt' | 'gte' | 'lt' | 'lte'
  | 'isEmpty' | 'notEmpty' | 'dateBetween' | 'tagHas'

export interface NoteViewFilterLeaf {
  key: string
  op: NoteViewFilterOp
  value?: string | number | boolean | Array<string | number>
}

export interface NoteViewFilterGroup {
  and?: NoteViewFilter[]
  or?: NoteViewFilter[]
  not?: NoteViewFilter
}

export type NoteViewFilter = NoteViewFilterLeaf | NoteViewFilterGroup

export interface NoteViewSort {
  key: string
  dir: 'asc' | 'desc'
}

export interface NoteViewGroup {
  key: string
  dir: 'asc' | 'desc'
}

export interface NoteViewConfig {
  columns: string[]
  filters?: NoteViewFilter
  sort?: NoteViewSort[]
  groupBy?: NoteViewGroup
}

export interface NoteView {
  id: string
  name: string
  config: NoteViewConfig
  orderKey: string
  createdAt: number
  updatedAt: number
}

export interface NotePropertyKeyInfo {
  key: string
  keyKey: string
  count: number
  lastUpdatedAt: number
  hidden: boolean
  alias: string
  orderKey: string
}

export type MergeNotesMode = 'into-target' | 'into-new'

export interface MergeNotesBody {
  rev: number
  sources: Array<{ id: string; rev: number }>
  mode?: MergeNotesMode
  keepSources?: boolean
}

export interface ExtractNoteTarget {
  id?: string
  title?: string
  folderId?: string | null
}

export interface ExtractNoteBody {
  sourceId: string
  from: number
  to: number
  target: ExtractNoteTarget
  replace?: 'link' | 'embed' | 'none'
  includeTags?: boolean
}

export interface ExtractNoteResponse {
  source: Note
  target: Note
  createdTarget: boolean
}

export interface ConflictPayload {
  code: 'conflict'
  message: string
  server: Note
}
