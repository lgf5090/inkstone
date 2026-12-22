/** Snapshot row schema and constants shared by snapshot creation and parsing. */
import { INKNOTE_LIMITS } from '@shared/inknote/constants'

export const INKNOTE_SNAPSHOT_FORMAT = 'inknote-snapshot'

export const INKNOTE_SNAPSHOT_VERSION = 1

export const  SNAPSHOT_LABEL_MAX = 80

export const  SNAPSHOT_KEEP = INKNOTE_LIMITS.snapshotRetention

export const  RESTORE_LEASE_MS = 5 * 60 * 1000

export const  WRITE_BATCH = 100

export const  ASSET_LOOKUP_BATCH = 90

export const  AUTO_SNAPSHOT_WINDOW_MS = 60 * 1000

export const  AUTO_SNAPSHOT_LIMIT = 2

export type  SnapshotCell = string | number | null

export type  SnapshotRow = Record<string, SnapshotCell>

export type  ColumnType = 'string' | 'int' | 'float' | 'string?' | 'int?'

export interface  ColumnDefinition {
  name: string
  type: ColumnType
}

export interface  SnapshotTable {
  table: string
  key: 'subjects' | 'notebooks' | 'notes' | 'pages' | 'templates' | 'note_versions' | 'note_links' | 'page_bookmarks' | 'note_sources' | 'study_cards'
  orderBy: string
  where?: string
  columns: readonly ColumnDefinition[]
}

export const  SNAPSHOT_TABLES: readonly SnapshotTable[] = [
  {
    table: 'inknote_subjects',
    key: 'subjects',
    orderBy: 'position, id',
    columns: [
      { name: 'id', type: 'string' },
      { name: 'name', type: 'string' },
      { name: 'position', type: 'int' },
      { name: 'created_at', type: 'int' },
      { name: 'updated_at', type: 'int' },
    ],
  },
  {
    table: 'inknote_notebooks',
    key: 'notebooks',
    orderBy: 'subject_id, position, id',
    columns: [
      { name: 'id', type: 'string' },
      { name: 'subject_id', type: 'string' },
      { name: 'name', type: 'string' },
      { name: 'cover_color', type: 'string' },
      { name: 'emoji', type: 'string' },
      { name: 'position', type: 'int' },
      { name: 'created_at', type: 'int' },
      { name: 'updated_at', type: 'int' },
    ],
  },
  {
    table: 'inknote_notes',
    key: 'notes',
    orderBy: 'created_at, id',
    where: 'encrypted = 0',
    columns: [
      { name: 'id', type: 'string' },
      { name: 'notebook_id', type: 'string' },
      { name: 'title', type: 'string' },
      { name: 'title_key', type: 'string' },
      { name: 'paper_style', type: 'string' },
      { name: 'paper_color', type: 'string' },
      { name: 'paper_spacing', type: 'string' },
      { name: 'page_width', type: 'int' },
      { name: 'page_height', type: 'int' },
      { name: 'content_width', type: 'int' },
      { name: 'content_height', type: 'int' },
      { name: 'color_tag', type: 'string?' },
      { name: 'pinned', type: 'int' },
      { name: 'page_count', type: 'int' },
      { name: 'content_bytes', type: 'int' },
      { name: 'cover_asset_id', type: 'string?' },
      { name: 'rev', type: 'int' },
      { name: 'created_at', type: 'int' },
      { name: 'updated_at', type: 'int' },
      { name: 'deleted_at', type: 'int?' },
    ],
  },
  {
    table: 'inknote_pages',
    key: 'pages',
    orderBy: 'note_id, position, id',
    where: `note_id IN (SELECT id FROM inknote_notes WHERE user_id = ?1 AND encrypted = 0)`,
    columns: [
      { name: 'id', type: 'string' },
      { name: 'note_id', type: 'string' },
      { name: 'position', type: 'int' },
      { name: 'content', type: 'string' },
      { name: 'search_text', type: 'string' },
      { name: 'rev', type: 'int' },
      { name: 'created_at', type: 'int' },
      { name: 'updated_at', type: 'int' },
    ],
  },
  {
    table: 'inknote_templates',
    key: 'templates',
    orderBy: 'created_at, id',
    columns: [
      { name: 'id', type: 'string' },
      { name: 'name', type: 'string' },
      { name: 'paper_style', type: 'string' },
      { name: 'paper_color', type: 'string' },
      { name: 'paper_spacing', type: 'string' },
      { name: 'bg_asset_id', type: 'string?' },
      { name: 'texts', type: 'string' },
      { name: 'title', type: 'string' },
      { name: 'sub', type: 'string' },
      { name: 'title_size', type: 'int' },
      { name: 'sub_size', type: 'int' },
      { name: 'created_at', type: 'int' },
      { name: 'updated_at', type: 'int' },
    ],
  },
  {
    table: 'inknote_note_versions',
    key: 'note_versions',
    orderBy: 'note_id, created_at, id',
    where: `note_id IN (SELECT id FROM inknote_notes WHERE user_id = ?1 AND encrypted = 0)`,
    columns: [
      { name: 'id', type: 'string' },
      { name: 'note_id', type: 'string' },
      { name: 'label', type: 'string' },
      { name: 'payload', type: 'string' },
      { name: 'created_at', type: 'int' },
    ],
  },
  {
    table: 'inknote_note_links',
    key: 'note_links',
    orderBy: 'source_note_id, created_at, id',
    where: `source_note_id IN (SELECT id FROM inknote_notes WHERE user_id = ?1 AND encrypted = 0)
      AND target_note_id IN (SELECT id FROM inknote_notes WHERE user_id = ?1 AND encrypted = 0)`,
    columns: [
      { name: 'id', type: 'string' },
      { name: 'source_note_id', type: 'string' },
      { name: 'target_note_id', type: 'string' },
      { name: 'target_page_id', type: 'string?' },
      { name: 'label', type: 'string' },
      { name: 'created_at', type: 'int' },
    ],
  },
  {
    table: 'inknote_page_bookmarks',
    key: 'page_bookmarks',
    orderBy: 'note_id, created_at, page_id',
    where: `note_id IN (SELECT id FROM inknote_notes WHERE user_id = ?1 AND encrypted = 0)`,
    columns: [
      { name: 'note_id', type: 'string' },
      { name: 'page_id', type: 'string' },
      { name: 'label', type: 'string' },
      { name: 'created_at', type: 'int' },
    ],
  },
  {
    table: 'inknote_note_sources',
    key: 'note_sources',
    orderBy: 'note_id',
    where: `note_id IN (SELECT id FROM inknote_notes WHERE user_id = ?1 AND encrypted = 0)`,
    columns: [
      { name: 'note_id', type: 'string' },
      { name: 'kind', type: 'string' },
      { name: 'asset_id', type: 'string' },
      { name: 'page_count', type: 'int' },
      { name: 'created_at', type: 'int' },
    ],
  },
  {
    table: 'inknote_study_cards',
    key: 'study_cards',
    orderBy: 'due_at, created_at, id',
    where: `note_id IN (SELECT id FROM inknote_notes WHERE user_id = ?1 AND encrypted = 0)`,
    columns: [
      { name: 'id', type: 'string' },
      { name: 'note_id', type: 'string' },
      { name: 'page_id', type: 'string' },
      { name: 'front', type: 'string' },
      { name: 'back', type: 'string' },
      { name: 'due_at', type: 'int' },
      { name: 'interval_days', type: 'int' },
      { name: 'ease', type: 'float' },
      { name: 'reviews', type: 'int' },
      { name: 'created_at', type: 'int' },
    ],
  },
]
