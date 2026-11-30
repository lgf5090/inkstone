/**
 * The Inknote slice of the account backup.
 *
 * Everything the app owns is written as one JSON document: tables, pages, settings, templates,
 * recordings with their timelines, and the bytes of every asset as base64. One file keeps the restore
 * inside the existing music/calendar path; the budget below is what keeps it inside the 64 MB upload
 * limit. Assets that would push the document past the budget are listed as missing instead of being
 * silently dropped, and the restore reports them.
 */
import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import { sanitizePageForSave, serializePageContent, extractPageText, parseTemplateTexts, utf8Bytes } from '@shared/inknote/parse'
import { sanitizeInknoteSettings, sanitizePaper } from '@shared/inknote/settings'
import type { InknoteAssetKind } from '@shared/inknote/types'
import {
  attachmentQuotaBytesForEnv,
  putAttachmentObject,
  selectAttachmentStorage,
} from '../attachments/backend'
import type { AttachmentObjectStorage } from '../attachments/keys'
import type { Env } from '../env'
import { sha256Hex } from '../lib/encoding'
import { ApiError, errorLogContext } from '../lib/errors'
import { isValidId } from '../lib/id'
import { inknoteAssetObjectKey, isInknoteAssetKind, scheduleInknoteCleanup, validateInknoteAssetBytes } from './assets'
import { createInknoteSnapshot, restoreInknoteSnapshot } from './snapshots'

export const INKNOTE_BACKUP_FORMAT = 'inknote-backup'
export const INKNOTE_BACKUP_VERSION = 1
export const INKNOTE_BACKUP_ASSET_BUDGET = 40 * 1024 * 1024
export const INKNOTE_BACKUP_MAX_BYTES = 64 * 1024 * 1024

const MAX_SUBJECTS = INKNOTE_LIMITS.subjectsPerUser
const MAX_NOTEBOOKS = INKNOTE_LIMITS.notebooksPerUser
const MAX_NOTES = INKNOTE_LIMITS.notesPerUser
const MAX_PAGES = 50_000
const MAX_TEMPLATES = INKNOTE_LIMITS.templatesPerUser
const MAX_RECORDINGS = 10_000
const MAX_ASSETS = 20_000
const MAX_NOTE_VERSIONS = 10_000
const MAX_NOTE_LINKS = 20_000
const MAX_PAGE_BOOKMARKS = 50_000
const MAX_NOTE_SOURCES = 10_000
const MAX_STUDY_CARDS = INKNOTE_LIMITS.studyCardsMax
const BATCH = 100

type Row = Record<string, unknown>

interface BackupAsset {
  id: string
  noteId: string | null
  pageId: string | null
  kind: InknoteAssetKind
  filename: string
  mime: string
  size: number
  sha256: string
  width: number | null
  height: number | null
  createdAt: number
  data?: string
}

export interface InknoteBackupDocument {
  format: typeof INKNOTE_BACKUP_FORMAT
  version: typeof INKNOTE_BACKUP_VERSION
  exportedAt: string
  subjects: Row[]
  notebooks: Row[]
  notes: Row[]
  pages: Row[]
  templates: Row[]
  recordings: Row[]
  assets: BackupAsset[]
  noteVersions: Row[]
  noteLinks: Row[]
  pageBookmarks: Row[]
  noteSources: Row[]
  studyCards: Row[]
  missingAssets: string[]
  settings: unknown
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
  return out
}

function record(value: unknown): Row | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') throw ApiError.badRequest('The Inknote backup has an invalid string')
  return value.slice(0, max)
}

function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw ApiError.badRequest('The Inknote backup has an invalid number')
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function optionalInteger(value: unknown, min: number, max: number): number | null {
  return value === null || value === undefined ? null : integer(value, min, max)
}

function real(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw ApiError.badRequest('The Inknote backup has an invalid number')
  return Math.min(max, Math.max(min, value))
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !isValidId(value)) throw ApiError.badRequest(`The Inknote backup has an invalid id: ${String(value).slice(0, 40)}`)
  return value
}

function optionalId(value: unknown): string | null {
  return value === null || value === undefined ? null : id(value)
}

function rows(value: unknown, max: number, label: string): Row[] {
  if (!Array.isArray(value)) throw ApiError.badRequest(`The Inknote backup has no ${label}`)
  if (value.length > max) throw ApiError.badRequest(`The Inknote backup has too many ${label}`)
  return value.map((entry) => {
    const row = record(entry)
    if (!row) throw ApiError.badRequest(`The Inknote backup has an invalid ${label} row`)
    return row
  })
}

export async function readBackupInknote(env: Env, userId: string): Promise<string | null> {
  const [subjects, notebooks, notes, pages, templates, recordings, assets, noteVersions, noteLinks, pageBookmarks, noteSources, studyCards, settings, locks] = await Promise.all([
    env.DB.prepare(`SELECT id, name, position FROM inknote_subjects WHERE user_id = ?1 ORDER BY position, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, subject_id, name, cover_color, emoji, position FROM inknote_notebooks WHERE user_id = ?1 ORDER BY position, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, notebook_id, title, paper_style, paper_color, paper_spacing, page_width, page_height, content_width, content_height, color_tag, pinned, page_count, content_bytes, cover_asset_id, rev, created_at, updated_at, deleted_at FROM inknote_notes WHERE user_id = ?1 AND encrypted = 0 ORDER BY created_at, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, note_id, position, content, rev, updated_at FROM inknote_pages WHERE user_id = ?1 ORDER BY note_id, position, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, name, paper_style, paper_color, paper_spacing, bg_asset_id, texts, title, sub, title_size, sub_size, created_at, updated_at FROM inknote_templates WHERE user_id = ?1 ORDER BY created_at, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, note_id, title, duration_ms, audio_asset_id, timeline_key, peaks, created_at FROM inknote_recordings WHERE user_id = ?1 ORDER BY created_at, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, note_id, page_id, kind, filename, mime, size, sha256, object_key, width, height, storage, created_at FROM inknote_assets WHERE user_id = ?1 ORDER BY created_at, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, note_id, label, payload, created_at FROM inknote_note_versions WHERE user_id = ?1 ORDER BY created_at, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, source_note_id, target_note_id, target_page_id, label, created_at FROM inknote_note_links WHERE user_id = ?1 ORDER BY created_at, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT note_id, page_id, label, created_at FROM inknote_page_bookmarks WHERE user_id = ?1 ORDER BY created_at, page_id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT note_id, kind, asset_id, page_count, created_at FROM inknote_note_sources WHERE user_id = ?1 ORDER BY note_id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT id, note_id, page_id, front, back, due_at, interval_days, ease, reviews, created_at FROM inknote_study_cards WHERE user_id = ?1 ORDER BY due_at, created_at, id`).bind(userId).all<Row>(),
    env.DB.prepare(`SELECT config FROM inknote_settings WHERE user_id = ?1`).bind(userId).first<{ config: string }>(),
    env.DB.prepare(`SELECT note_id FROM inknote_note_locks WHERE user_id = ?1`).bind(userId).all<{ note_id: string }>(),
  ])
  const lockedIds = new Set((locks.results ?? []).map((row) => row.note_id))
  pages.results = pages.results.filter((row) => !lockedIds.has(String(row.note_id)))
  recordings.results = recordings.results.filter((row) => !lockedIds.has(String(row.note_id)))
  assets.results = assets.results.filter((row) => row.note_id === null || !lockedIds.has(String(row.note_id)))
  noteVersions.results = noteVersions.results.filter((row) => !lockedIds.has(String(row.note_id)))
  noteLinks.results = noteLinks.results.filter((row) => !lockedIds.has(String(row.source_note_id)) && !lockedIds.has(String(row.target_note_id)))
  pageBookmarks.results = pageBookmarks.results.filter((row) => !lockedIds.has(String(row.note_id)))
  noteSources.results = noteSources.results.filter((row) => !lockedIds.has(String(row.note_id)))
  studyCards.results = studyCards.results.filter((row) => !lockedIds.has(String(row.note_id)))
  if (subjects.results.length === 0 && notes.results.length === 0 && templates.results.length === 0 && assets.results.length === 0 && recordings.results.length === 0) return null

  let budget = INKNOTE_BACKUP_ASSET_BUDGET
  const missingAssets: string[] = []
  const backedAssets: BackupAsset[] = []
  for (const row of assets.results) {
    const size = Number(row.size)
    const storage = row.storage === 'kv' ? 'kv' : 'r2'
    const base = {
      id: String(row.id),
      noteId: row.note_id === null ? null : String(row.note_id),
      pageId: row.page_id === null ? null : String(row.page_id),
      kind: String(row.kind) as InknoteAssetKind,
      filename: String(row.filename),
      mime: String(row.mime),
      size,
      sha256: String(row.sha256),
      width: row.width === null ? null : Number(row.width),
      height: row.height === null ? null : Number(row.height),
      createdAt: Number(row.created_at),
    }
    if (size > budget) { missingAssets.push(base.id); continue }
    const object = await readStorage(env, storage, String(row.object_key))
    if (!object) { missingAssets.push(base.id); continue }
    budget -= object.length
    backedAssets.push({ ...base, size: object.length, data: bytesToBase64(object) })
  }

  const backedRecordings: Row[] = []
  for (const row of recordings.results) {
    let events: unknown[] = []
    if (env.FILES) {
      const object = await env.FILES.get(String(row.timeline_key))
      if (object) {
        try {
          const value = await object.json() as unknown
          if (Array.isArray(value)) events = value
        } catch { events = [] }
      }
    }
    backedRecordings.push({
      id: String(row.id),
      noteId: String(row.note_id),
      title: String(row.title),
      durationMs: Number(row.duration_ms),
      audioAssetId: String(row.audio_asset_id),
      peaks: safeJson(String(row.peaks), []),
      createdAt: Number(row.created_at),
      events,
    })
  }

  const document: InknoteBackupDocument = {
    format: INKNOTE_BACKUP_FORMAT,
    version: INKNOTE_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    subjects: subjects.results,
    notebooks: notebooks.results,
    notes: notes.results,
    pages: pages.results,
    templates: templates.results,
    recordings: backedRecordings,
    assets: backedAssets,
    noteVersions: noteVersions.results,
    noteLinks: noteLinks.results,
    pageBookmarks: pageBookmarks.results,
    noteSources: noteSources.results,
    studyCards: studyCards.results,
    missingAssets,
    settings: settings ? safeJson(settings.config, {}) : null,
  }
  return JSON.stringify(document)
}

async function readStorage(env: Env, storage: AttachmentObjectStorage, key: string): Promise<Uint8Array | null> {
  if (storage === 'r2') {
    if (!env.FILES) return null
    const object = await env.FILES.get(key)
    return object ? new Uint8Array(await object.arrayBuffer()) : null
  }
  if (!env.FILES_KV) return null
  const value = await env.FILES_KV.get(key, 'arrayBuffer')
  return value ? new Uint8Array(value) : null
}

function safeJson(value: string, fallback: unknown): unknown {
  try { return JSON.parse(value) as unknown } catch { return fallback }
}

export interface InknoteRestoreSummary {
  subjects: number
  notebooks: number
  notes: number
  pages: number
  templates: number
  recordings: number
  assets: number
  missingAssets: string[]
}

export async function applyBackupInknote(env: Env, userId: string, source: string): Promise<InknoteRestoreSummary> {
  if (source.length > INKNOTE_BACKUP_MAX_BYTES) {
    throw ApiError.tooLarge('The Inknote backup exceeds the 64 MB import limit')
  }
  let value: unknown
  try { value = JSON.parse(source) as unknown } catch { throw ApiError.badRequest('The Inknote backup is not valid JSON') }
  const row = record(value)
  if (!row || row.format !== INKNOTE_BACKUP_FORMAT || row.version !== INKNOTE_BACKUP_VERSION) {
    throw ApiError.badRequest('The Inknote backup has an unsupported format')
  }
  const locked = await env.DB.prepare(`SELECT note_id FROM inknote_note_locks WHERE user_id = ?1 LIMIT 1`).bind(userId).first()
  if (locked) throw ApiError.conflict('Unlock all notes before restoring an Inknote backup')
  const subjects = rows(row.subjects, MAX_SUBJECTS, 'subjects')
  const notebooks = rows(row.notebooks, MAX_NOTEBOOKS, 'notebooks')
  const notes = rows(row.notes, MAX_NOTES, 'notes')
  const pages = rows(row.pages, MAX_PAGES, 'pages')
  const templates = rows(row.templates, MAX_TEMPLATES, 'templates')
  const recordings = rows(row.recordings, MAX_RECORDINGS, 'recordings')
  const assets = rows(row.assets, MAX_ASSETS, 'assets') as unknown as BackupAsset[]
  const noteVersions = row.noteVersions === undefined ? [] : rows(row.noteVersions, MAX_NOTE_VERSIONS, 'note versions')
  const noteLinks = row.noteLinks === undefined ? [] : rows(row.noteLinks, MAX_NOTE_LINKS, 'note links')
  const pageBookmarks = row.pageBookmarks === undefined ? [] : rows(row.pageBookmarks, MAX_PAGE_BOOKMARKS, 'page bookmarks')
  const noteSources = row.noteSources === undefined ? [] : rows(row.noteSources, MAX_NOTE_SOURCES, 'note sources')
  const studyCards = row.studyCards === undefined ? [] : rows(row.studyCards, MAX_STUDY_CARDS, 'study cards')
  const missingAssets = Array.isArray(row.missingAssets)
    ? row.missingAssets.filter((entry): entry is string => typeof entry === 'string' && isValidId(entry))
    : []

  const storage = selectAttachmentStorage(env)
  if (!storage) throw new ApiError(503, 'storage_unavailable', 'This instance has no attachment storage and cannot restore Inknote backups')
  const objects: { key: string; bytes: Uint8Array; filename: string; mime: string; sha256: string; id: string }[] = []
  const assetStatements: D1PreparedStatement[] = []
  const backupAssetIds = new Set<string>()
  let restoredAssets = 0
  let restoredBytes = 0
  for (const raw of assets) {
    const assetId = id(raw.id)
    if (typeof raw.kind !== 'string' || !isInknoteAssetKind(raw.kind)) throw ApiError.badRequest('The Inknote backup has an invalid asset kind')
    const kind = raw.kind
    const filename = text(raw.filename, 255)
    const reportedMime = text(raw.mime, 255)
    const data = typeof raw.data === 'string' ? raw.data : null
    if (!data) continue
    const bytes = base64ToBytes(data)
    if (bytes.byteLength > INKNOTE_LIMITS.assetMaxBytes) throw ApiError.badRequest('The Inknote backup has an asset over 25 MB')
    const validated = validateInknoteAssetBytes(kind, bytes, reportedMime)
    const key = inknoteAssetObjectKey(kind, userId, assetId, validated.mime, filename)
    const sha256 = await sha256Hex(bytes)
    objects.push({ key, bytes, filename, mime: validated.mime, sha256, id: assetId })
    backupAssetIds.add(assetId)
    restoredBytes += bytes.byteLength
    assetStatements.push(env.DB.prepare(
      `INSERT OR REPLACE INTO inknote_assets (user_id, id, note_id, page_id, kind, filename, mime, size, sha256, object_key, width, height, storage, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    ).bind(
      userId, assetId, optionalId(raw.noteId), optionalId(raw.pageId), kind, filename, validated.mime,
      bytes.byteLength, sha256, key, validated.width, validated.height, storage, integer(raw.createdAt, 0, Number.MAX_SAFE_INTEGER),
    ))
    restoredAssets += 1
  }
  assets.length = 0

  const used = await env.DB.prepare(`SELECT COALESCE(SUM(size), 0) AS bytes FROM inknote_assets WHERE user_id = ?1`).bind(userId).first<{ bytes: number }>()
  const existingAssetIds = [...backupAssetIds]
  const existingAssetIdSet = new Set<string>()
  let replacedBytes = 0
  for (let offset = 0; offset < existingAssetIds.length; offset += 80) {
    const chunk = existingAssetIds.slice(offset, offset + 80)
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await env.DB.prepare(`SELECT id, size FROM inknote_assets WHERE user_id = ?1 AND id IN (${placeholders})`).bind(userId, ...chunk).all<{ id: string; size: number }>()
    for (const row of results ?? []) {
      existingAssetIdSet.add(row.id)
      replacedBytes += Number(row.size) || 0
    }
  }
  if (Number(used?.bytes ?? 0) - replacedBytes + restoredBytes > attachmentQuotaBytesForEnv(env)) {
    throw ApiError.tooLarge('The Inknote backup exceeds the attachment quota')
  }

  const subjectIds = new Set(subjects.map((entry) => id(entry.id)))
  const notebookIds = new Set(notebooks.map((entry) => id(entry.id)))
  const noteIds = new Set(notes.map((entry) => id(entry.id)))
  for (const entry of notebooks) if (!subjectIds.has(id(entry.subject_id))) throw ApiError.badRequest('The Inknote backup references an unknown project')
  for (const entry of notes) if (!notebookIds.has(id(entry.notebook_id))) throw ApiError.badRequest('The Inknote backup references an unknown notebook')

  const pageStatements: D1PreparedStatement[] = []
  const pageAssetIds = new Set<string>()
  const pageKeys = new Set<string>()
  const noteStats = new Map<string, { pages: number; bytes: number }>()
  const pageCount = pages.length
  for (const entry of pages) {
    const noteId = id(entry.note_id)
    pageKeys.add(`${noteId}:${id(entry.id)}`)
    if (!noteIds.has(noteId)) throw ApiError.badRequest('The Inknote backup has a page for an unknown note')
    const safe = sanitizePageForSave(typeof entry.content === 'string' ? entry.content : '')
    if (!safe.ok) throw ApiError.badRequest('The Inknote backup has an invalid page')
    const content = serializePageContent(safe.result.content)
    const bytes = utf8Bytes(content)
    const stats = noteStats.get(noteId) ?? { pages: 0, bytes: 0 }
    stats.pages += 1
    stats.bytes += bytes
    noteStats.set(noteId, stats)
    for (const assetId of safe.result.assetIds) pageAssetIds.add(assetId)
    pageStatements.push(env.DB.prepare('INSERT OR REPLACE INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
      .bind(userId, id(entry.id), noteId, integer(entry.position, 0, 100_000), content, extractPageText(safe.result.content), integer(entry.rev, 0, Number.MAX_SAFE_INTEGER), Date.now(), integer(entry.updated_at, 0, Number.MAX_SAFE_INTEGER)))
  }
  pages.length = 0
  for (const [noteId, stats] of noteStats) {
    if (stats.pages > INKNOTE_LIMITS.pagesPerNote) throw ApiError.badRequest(`The Inknote backup note ${noteId} exceeds the page limit`)
    if (stats.bytes > INKNOTE_LIMITS.noteContentMaxBytes) throw ApiError.badRequest(`The Inknote backup note ${noteId} exceeds the content limit`)
  }

  const referencedAssets = new Set<string>(pageAssetIds)
  for (const entry of notes) {
    const cover = optionalId(entry.cover_asset_id)
    if (cover) referencedAssets.add(cover)
  }
  for (const entry of templates) {
    const background = optionalId(entry.bg_asset_id)
    if (background) referencedAssets.add(background)
  }
  for (const entry of recordings) referencedAssets.add(id(entry.audioAssetId))
  for (const entry of noteSources) referencedAssets.add(id(entry.asset_id))
  const missingReferences = [...referencedAssets].filter((assetId) => !backupAssetIds.has(assetId))
  for (let offset = 0; offset < missingReferences.length; offset += 80) {
    const chunk = missingReferences.slice(offset, offset + 80)
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await env.DB.prepare(`SELECT id FROM inknote_assets WHERE user_id = ?1 AND id IN (${placeholders})`).bind(userId, ...chunk).all<{ id: string }>()
    for (const row of results ?? []) referencedAssets.delete(row.id)
  }
  if ([...referencedAssets].some((assetId) => !backupAssetIds.has(assetId))) {
    throw ApiError.badRequest('The Inknote backup references an unknown asset')
  }

  const statements: D1PreparedStatement[] = []
  for (const entry of subjects) {
    statements.push(env.DB.prepare('INSERT OR REPLACE INTO inknote_subjects (user_id, id, name, position, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
      .bind(userId, id(entry.id), text(entry.name, 200), integer(entry.position, 0, 100_000), Date.now(), Date.now()))
  }
  for (const entry of notebooks) {
    statements.push(env.DB.prepare('INSERT OR REPLACE INTO inknote_notebooks (user_id, id, subject_id, name, cover_color, emoji, position, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
      .bind(userId, id(entry.id), id(entry.subject_id), text(entry.name, 200), text(entry.cover_color, 32), text(entry.emoji, 16), integer(entry.position, 0, 100_000), Date.now(), Date.now()))
  }
  for (const entry of notes) {
    const paper = sanitizePaper({ style: entry.paper_style, color: entry.paper_color, spacing: entry.paper_spacing })
    const title = text(entry.title, INKNOTE_LIMITS.titleMaxLength)
    const stats = noteStats.get(id(entry.id)) ?? { pages: 0, bytes: 0 }
    statements.push(env.DB.prepare(`INSERT OR REPLACE INTO inknote_notes (user_id, id, notebook_id, title, title_key, paper_style, paper_color, paper_spacing, page_width, page_height, content_width, content_height, color_tag, pinned, page_count, content_bytes, cover_asset_id, rev, created_at, updated_at, deleted_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)`)
      .bind(
        userId, id(entry.id), id(entry.notebook_id), title, title.toLowerCase(), paper.style, paper.color, paper.spacing,
        integer(entry.page_width, 200, 4000), integer(entry.page_height, 200, 4000), integer(entry.content_width, 1, 8000), integer(entry.content_height, 1, 8000),
        entry.color_tag === null ? null : text(entry.color_tag, 32), entry.pinned ? 1 : 0, stats.pages, stats.bytes,
        optionalId(entry.cover_asset_id), integer(entry.rev, 0, Number.MAX_SAFE_INTEGER), integer(entry.created_at, 0, Number.MAX_SAFE_INTEGER),
        integer(entry.updated_at, 0, Number.MAX_SAFE_INTEGER), optionalInteger(entry.deleted_at, 0, Number.MAX_SAFE_INTEGER),
      ))
  }
  for (const entry of templates) {
    const paper = sanitizePaper({ style: entry.paper_style, color: entry.paper_color, spacing: entry.paper_spacing })
    const texts = parseTemplateTexts(entry.texts)
    if (!texts) throw ApiError.badRequest('The Inknote backup has invalid template text')
    statements.push(env.DB.prepare(`INSERT OR REPLACE INTO inknote_templates (user_id, id, name, paper_style, paper_color, paper_spacing, bg_asset_id, texts, title, sub, title_size, sub_size, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`)
      .bind(userId, id(entry.id), text(entry.name, INKNOTE_LIMITS.nameMaxLength), paper.style, paper.color, paper.spacing, optionalId(entry.bg_asset_id), JSON.stringify(texts), text(entry.title, INKNOTE_LIMITS.titleMaxLength), text(entry.sub, INKNOTE_LIMITS.titleMaxLength), integer(entry.title_size, 8, 96), integer(entry.sub_size, 8, 96), integer(entry.created_at, 0, Number.MAX_SAFE_INTEGER), integer(entry.updated_at, 0, Number.MAX_SAFE_INTEGER)))
  }
  statements.push(...assetStatements)
  for (const entry of recordings) if (!noteIds.has(id(entry.noteId))) throw ApiError.badRequest('The Inknote backup has a recording for an unknown note')

  for (const entry of noteVersions) {
    const noteId = id(entry.note_id)
    if (!noteIds.has(noteId) || typeof entry.payload !== 'string' || entry.payload.length > INKNOTE_LIMITS.noteContentMaxBytes * 6) {
      throw ApiError.badRequest('The Inknote backup has an invalid note version')
    }
    statements.push(env.DB.prepare(
      `INSERT OR REPLACE INTO inknote_note_versions (user_id, id, note_id, label, payload, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    ).bind(userId, id(entry.id), noteId, text(entry.label, 120), entry.payload, integer(entry.created_at, 0, Number.MAX_SAFE_INTEGER)))
  }
  for (const entry of noteLinks) {
    const sourceNoteId = id(entry.source_note_id)
    const targetNoteId = id(entry.target_note_id)
    const targetPageId = optionalId(entry.target_page_id)
    if (!noteIds.has(sourceNoteId) || !noteIds.has(targetNoteId) || (targetPageId && !pageKeys.has(`${targetNoteId}:${targetPageId}`))) {
      throw ApiError.badRequest('The Inknote backup has an invalid note link')
    }
    statements.push(env.DB.prepare(
      `INSERT OR REPLACE INTO inknote_note_links (user_id, id, source_note_id, target_note_id, target_page_id, label, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    ).bind(userId, id(entry.id), sourceNoteId, targetNoteId, targetPageId, text(entry.label, 120), integer(entry.created_at, 0, Number.MAX_SAFE_INTEGER)))
  }
  for (const entry of pageBookmarks) {
    const noteId = id(entry.note_id)
    const pageId = id(entry.page_id)
    if (!pageKeys.has(`${noteId}:${pageId}`)) throw ApiError.badRequest('The Inknote backup has an invalid page bookmark')
    statements.push(env.DB.prepare(
      `INSERT OR REPLACE INTO inknote_page_bookmarks (user_id, note_id, page_id, label, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
    ).bind(userId, noteId, pageId, text(entry.label, 120), integer(entry.created_at, 0, Number.MAX_SAFE_INTEGER)))
  }
  for (const entry of noteSources) {
    const noteId = id(entry.note_id)
    if (!noteIds.has(noteId) || entry.kind !== 'pdf') throw ApiError.badRequest('The Inknote backup has an invalid note source')
    statements.push(env.DB.prepare(
      `INSERT OR REPLACE INTO inknote_note_sources (user_id, note_id, kind, asset_id, page_count, created_at)
       VALUES (?1, ?2, 'pdf', ?3, ?4, ?5)`,
    ).bind(userId, noteId, id(entry.asset_id), integer(entry.page_count, 1, 10_000), integer(entry.created_at, 0, Number.MAX_SAFE_INTEGER)))
  }
  for (const entry of studyCards) {
    const noteId = id(entry.note_id)
    const pageId = id(entry.page_id)
    const front = text(entry.front, INKNOTE_LIMITS.studyTextMax).trim()
    const back = text(entry.back, INKNOTE_LIMITS.studyTextMax).trim()
    if (!noteIds.has(noteId) || !pageKeys.has(`${noteId}:${pageId}`) || !front || !back) throw ApiError.badRequest('The Inknote backup has an invalid study card')
    statements.push(env.DB.prepare(
      `INSERT OR REPLACE INTO inknote_study_cards (id, user_id, note_id, page_id, front, back, due_at, interval_days, ease, reviews, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    ).bind(id(entry.id), userId, noteId, pageId, front, back,
      integer(entry.due_at, 0, Number.MAX_SAFE_INTEGER), integer(entry.interval_days, 0, 365),
      real(entry.ease, 1.3, 2.8), integer(entry.reviews, 0, 1_000_000), integer(entry.created_at, 0, Number.MAX_SAFE_INTEGER)))
  }

  const preImport = await createInknoteSnapshot(env, userId, 'before-import')
  const writtenObjects: typeof objects = []
  let d1Started = false
  try {
    for (const object of objects) {
      await putAttachmentObject(env, storage, object.key, object.bytes, {
        userId,
        objectId: object.id,
        kind: 'attachment',
        filename: object.filename,
        mime: object.mime,
        sha256: object.sha256,
      })
      writtenObjects.push(object)
    }
    for (let offset = 0; offset < statements.length; offset += BATCH) {
      d1Started = true
      await env.DB.batch(statements.slice(offset, offset + BATCH))
    }
    // A page can be nearly 1.8 MB; one statement at a time keeps a restore inside D1's batch payload.
    for (const statement of pageStatements) {
      d1Started = true
      await statement.run()
    }

    let restoredRecordings = 0
    if (env.FILES) {
      for (const entry of recordings) {
        const recordingId = id(entry.id)
        const key = `inknote/txt/${userId}/recordings/${recordingId}.json`
        const events = Array.isArray(entry.events) ? entry.events : []
        const peaks = Array.isArray(entry.peaks)
          ? entry.peaks.filter((value): value is number => typeof value === 'number' && Number.isFinite(value)).slice(0, 64).map((value) => Math.max(0, Math.min(1, value)))
          : []
        await env.FILES.put(key, JSON.stringify(events), { httpMetadata: { contentType: 'application/json' }, customMetadata: { userId, objectId: recordingId, kind: 'recording-timeline' } })
        await env.DB.prepare('INSERT OR REPLACE INTO inknote_recordings (user_id, id, note_id, title, duration_ms, audio_asset_id, timeline_key, peaks, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
          .bind(userId, recordingId, id(entry.noteId), text(entry.title, 200), integer(entry.durationMs, 0, INKNOTE_LIMITS.recordingMaxMs), id(entry.audioAssetId), key, JSON.stringify(peaks), integer(entry.createdAt, 0, Number.MAX_SAFE_INTEGER))
          .run()
        restoredRecordings += 1
      }
    }

    if (row.settings) {
      const config = sanitizeInknoteSettings(row.settings)
      await env.DB.prepare('INSERT OR REPLACE INTO inknote_settings (user_id, config, updated_at) VALUES (?1, ?2, ?3)')
        .bind(userId, JSON.stringify(config), Date.now()).run()
    }

    return {
      subjects: subjects.length,
      notebooks: notebooks.length,
      notes: notes.length,
      pages: pageCount,
      templates: templates.length,
      recordings: restoredRecordings,
      assets: restoredAssets,
      missingAssets,
    }
  } catch (error) {
    const newObjects = writtenObjects.filter((object) => !existingAssetIdSet.has(object.id))
    if (newObjects.length) {
      await scheduleInknoteCleanup(env.DB, userId, newObjects.map((object) => ({ objectKey: object.key, storage })))
        .catch((cleanupError) => console.warn('[inkstone] Could not queue failed Inknote import assets for cleanup:', errorLogContext(cleanupError)))
    }
    if (d1Started) {
      try {
        await restoreInknoteSnapshot(env, userId, preImport.id)
      } catch (rollbackError) {
        console.error('[inkstone] Inknote backup rollback failed', errorLogContext(error), errorLogContext(rollbackError))
        throw new ApiError(500, 'internal', 'Inknote backup import failed and the rollback failed')
      }
    }
    throw error
  }
}

