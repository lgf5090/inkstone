/** Shared bookmark ref formats and validation for generalized note bookmarks. */
const ID_RE = /^[0-9a-hjkmnp-tv-z]{26}$/

function isValidId(value: string): boolean {
  return ID_RE.test(value)
}

export const BOOKMARK_KINDS = ['note', 'folder', 'heading', 'block', 'search', 'graph'] as const
export type BookmarkKind = (typeof BOOKMARK_KINDS)[number]

export interface ParsedBookmarkRef {
  kind: BookmarkKind
  noteId: string | null
  folderId: string | null
  slug: string | null
  blockId: string | null
  query: string | null
  centerId: string | null
}

export const BOOKMARK_LIMITS = {
  perUser: 500,
  title: 200,
  group: 80,
  orderKey: 120,
  slug: 200,
  blockId: 100,
  query: 500,
} as const

export function normalizeBookmarkGroup(value: unknown): string {
  if (typeof value !== 'string') return ''
  return [...value.trim()].slice(0, BOOKMARK_LIMITS.group).join('')
}

export function normalizeBookmarkTitle(value: unknown): string {
  if (typeof value !== 'string') return ''
  return [...value.trim()].slice(0, BOOKMARK_LIMITS.title).join('')
}

export function noteBookmarkRef(noteId: string): string {
  return `note:${noteId}`
}

export function folderBookmarkRef(folderId: string): string {
  return `folder:${folderId}`
}

export function headingBookmarkRef(noteId: string, slug: string): string {
  return `heading:${noteId}#${slug}`
}

export function blockBookmarkRef(noteId: string, blockId: string): string {
  return `block:${noteId}#^${blockId}`
}

export function searchBookmarkRef(query: string): string {
  return `search:${query.trim()}`
}

export function graphBookmarkRef(centerId?: string | null): string {
  return `graph:${centerId ?? ''}`
}

export function parseBookmarkRef(ref: string): ParsedBookmarkRef | null {
  const colon = ref.indexOf(':')
  if (colon <= 0) return null
  const kind = ref.slice(0, colon) as BookmarkKind
  const value = ref.slice(colon + 1)
  const empty: ParsedBookmarkRef = {
    kind,
    noteId: null,
    folderId: null,
    slug: null,
    blockId: null,
    query: null,
    centerId: null,
  }
  switch (kind) {
    case 'note':
      return isValidId(value) ? { ...empty, noteId: value } : null
    case 'folder':
      return isValidId(value) ? { ...empty, folderId: value } : null
    case 'heading': {
      const hash = value.indexOf('#')
      if (hash <= 0) return null
      const noteId = value.slice(0, hash)
      const slug = value.slice(hash + 1)
      if (!isValidId(noteId) || !slug.trim() || [...slug].length > BOOKMARK_LIMITS.slug) return null
      if (/[\u0000-\u001f]/.test(slug)) return null
      return { ...empty, noteId, slug }
    }
    case 'block': {
      const hash = value.indexOf('#^')
      if (hash <= 0) return null
      const noteId = value.slice(0, hash)
      const blockId = value.slice(hash + 2)
      if (!isValidId(noteId) || !/^[A-Za-z0-9_-]{1,100}$/.test(blockId)) return null
      return { ...empty, noteId, blockId }
    }
    case 'search': {
      const query = value.trim()
      if (!query || [...query].length > BOOKMARK_LIMITS.query) return null
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(query)) return null
      return { ...empty, query }
    }
    case 'graph': {
      if (!value) return { ...empty }
      return isValidId(value) ? { ...empty, centerId: value } : null
    }
    default:
      return null
  }
}

export function canonicalBookmarkRef(kind: BookmarkKind, ref: string): string | null {
  const parsed = parseBookmarkRef(ref.trim())
  if (!parsed || parsed.kind !== kind) return null
  switch (kind) {
    case 'heading':
      return headingBookmarkRef(parsed.noteId!, parsed.slug!)
    case 'block':
      return blockBookmarkRef(parsed.noteId!, parsed.blockId!)
    case 'search':
      return searchBookmarkRef(parsed.query!)
    default:
      return ref.trim()
  }
}

export function bookmarkSourceNoteId(parsed: ParsedBookmarkRef): string | null {
  if (parsed.kind === 'note' || parsed.kind === 'heading' || parsed.kind === 'block') return parsed.noteId
  return parsed.centerId
}