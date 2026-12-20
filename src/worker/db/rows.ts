import type { Folder, Note, NoteSummary, NoteVersionMeta, Tag } from '@shared/types'
import { sortTagNames } from '@shared/markdown-utils'


export interface NoteRow {
  id: string
  user_id: string
  folder_id: string | null
  title: string
  content: string
  excerpt: string
  rev: number
  word_count: number
  char_count: number
  is_pinned: number
  is_starred: number
  is_archived: number
  /** 1 when `title` and `content` are client-sealed envelopes rather than readable text. */
  is_encrypted: number
  position: number
  content_hash: string
  created_at: number
  updated_at: number
  deleted_at: number | null

  tag_names?: string | null
}

export interface FolderRow {
  id: string
  parent_id: string | null
  name: string
  icon: string | null
  color: string | null
  position: number
  created_at: number
  updated_at: number
  note_count?: number
}

/**
 * The folder columns a `Folder` response is built from, aliased for `folders f`.
 *
 * Lives beside `FolderRow` because every folder read has to project exactly the fields `toFolder`
 * maps, and `note_count` is the one extra a listing may add on its own.
 */
export const FOLDER_SELECT = `f.id, f.parent_id, f.name, f.icon, f.color, f.position, f.created_at, f.updated_at`

export interface TagRow {
  id: string
  name: string
  color: string | null
  is_pinned?: number
  created_at: number
  note_count?: number
}

export function toNoteSummary(row: NoteRow): NoteSummary {
  return {
    id: row.id,
    title: row.title,
    excerpt: row.excerpt,
    folderId: row.folder_id,
    tags: splitTags(row.tag_names),
    isPinned: row.is_pinned === 1,
    isStarred: row.is_starred === 1,
    isArchived: row.is_archived === 1,
    isEncrypted: row.is_encrypted === 1,
    wordCount: row.word_count,
    charCount: row.char_count,
    rev: row.rev,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  }
}

export function toNote(row: NoteRow): Note {
  return { ...toNoteSummary(row), content: row.content }
}

export function toFolder(row: FolderRow): Folder {
  const folder: Folder = {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    icon: row.icon,
    color: row.color,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (row.note_count !== undefined) folder.noteCount = row.note_count
  return folder
}

export function toTag(row: TagRow): Tag {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    isPinned: row.is_pinned === 1,
    count: row.note_count ?? 0,
    createdAt: row.created_at,
  }
}

export function toVersionMeta(row: {
  id: string
  note_id: string
  title: string
  size: number
  created_at: number
}): NoteVersionMeta {
  return {
    id: row.id,
    noteId: row.note_id,
    title: row.title,
    size: row.size,
    createdAt: row.created_at,
  }
}


export const TAG_SEP_CODE = 1

export function splitTags(joined: string | null | undefined): string[] {
  if (!joined) return []
  return sortTagNames(joined.split(String.fromCharCode(TAG_SEP_CODE)).filter(Boolean))
}


const NOTE_COLUMNS_BASE = `n.id, n.user_id, n.folder_id, n.title, n.excerpt, n.rev,
  n.word_count, n.char_count, n.is_pinned, n.is_starred, n.is_archived, n.is_encrypted, n.position,
  n.content_hash, n.created_at, n.updated_at, n.deleted_at`

/** Listing columns without tags; pair with noteTagsQueryForPage so a page pays one join. */
export const NOTE_COLUMNS_NOTAGS = NOTE_COLUMNS_BASE

/**
 * The per-row subquery is the cheap shape for a handful of rows: SQLite runs it once per
 * note. A page of 500 turns it into 500 index walks whose tags are never indexed for it,
 * so listings use NOTE_COLUMNS_NOTAGS plus noteTagsQueryForPage in the same batch.
 */
export const NOTE_COLUMNS = `${NOTE_COLUMNS_BASE},
  (SELECT GROUP_CONCAT(t.name, char(1)) FROM note_tags nt
     JOIN tags t ON t.id = nt.tag_id
    WHERE nt.note_id = n.id AND t.user_id = n.user_id) AS tag_names`

export const NOTE_COLUMNS_FULL = `${NOTE_COLUMNS}, n.content`

export interface NoteTagRow {
  note_id: string
  name: string
}

/**
 * Mirrors an already-built page query (`from` is the `FROM notes n WHERE … ORDER BY … LIMIT …`
 * tail) to fetch that page's tags as flat rows. `?1` must be bound to the account id.
 */
export function noteTagsQueryForPage(pageFrom: string): string {
  return `SELECT nt.note_id, t.name FROM note_tags nt
    JOIN tags t ON t.id = nt.tag_id AND t.user_id = ?1
   WHERE nt.note_id IN (SELECT n.id ${pageFrom})`
}

/** Rewrites rows in place so the existing mappers keep reading `tag_names`. */
export function attachNoteTags<T extends { id: string; tag_names?: string | null }>(
  rows: T[],
  tagRows: NoteTagRow[],
): void {
  if (!rows.length) return
  const owned = new Set(rows.map((row) => row.id))
  const byNote = new Map<string, string[]>()
  for (const tagRow of tagRows) {
    if (!owned.has(tagRow.note_id)) continue
    const names = byNote.get(tagRow.note_id)
    if (names) names.push(tagRow.name)
    else byNote.set(tagRow.note_id, [tagRow.name])
  }
  for (const row of rows) {
    const names = byNote.get(row.id)
    row.tag_names = names ? names.join(String.fromCharCode(TAG_SEP_CODE)) : null
  }
}

/** Body + metadata without the per-row tag GROUP_CONCAT subquery. */
export const NOTE_CONTENT_COLUMNS = `n.id, n.user_id, n.folder_id, n.title, n.excerpt, n.rev,
  n.word_count, n.char_count, n.is_pinned, n.is_starred, n.is_archived, n.position,
  n.content_hash, n.created_at, n.updated_at, n.deleted_at, n.content`

const TAG_SELECT_COLUMNS = `t.id, t.name, t.color, t.is_pinned, t.created_at,
  COUNT(n.id) AS note_count`

export function tagSelectQuery(whereClause: string): string {
  // Locked (sealed) notes contribute nothing to tag names or counts: the tag rows were derived
  // from plaintext, so keeping them in a listing would leak what the lock is meant to hide.
  return `SELECT ${TAG_SELECT_COLUMNS}
    FROM tags t
    LEFT JOIN note_tags nt ON nt.tag_id = t.id
    LEFT JOIN notes n ON n.id = nt.note_id AND n.user_id = t.user_id
      AND n.deleted_at IS NULL AND n.is_archived = 0 AND n.is_encrypted = 0
   WHERE ${whereClause}
   GROUP BY t.id, t.name, t.color, t.is_pinned, t.created_at`
}

/**
 * The tag subtree rule, written once.
 *
 * A tag covers everything beneath it, so filtering or counting `work` also means `work/meeting`; the
 * caller supplies the second bind as `likePattern(`${scope}/`)`, and the `/` in that pattern is what
 * stops `work` from claiming the unrelated sibling `workshop`. Both halves are the SQL spelling of
 * `tagInScope()`, which the offline shell applies in TypeScript, and `COLLATE NOCASE` is the collation
 * `idx_tags_name_nocase` is built on — a filter that folded differently would disagree with the
 * sidebar count it is supposed to match.
 *
 * `nameParam` and `prefixParam` are placeholders already numbered against the caller's own bind list,
 * because these predicates are spliced into a query whose parameter numbers are counted by hand.
 */
export function tagScopePredicate(column: string, nameParam: string, prefixParam: string): string {
  return `(${column} = ${nameParam} COLLATE NOCASE OR ${column} LIKE ${prefixParam} COLLATE NOCASE ESCAPE '\\')`
}
