import type { AppBindings } from '../env'
import type { NoteQuotaBudget } from '../db/quota'
import type { ObsidianAssetIndex } from '../lib/obsidian-import'
import { hasAttachmentStorage } from '../attachments/backend'
import type { ExistingAttachmentRow, ExistingNoteIndex, TransferStore } from '../transfer/store'
/** Transfer import path filters, bundle selectors, conflict parsing and warning helpers. */
import { backupCompletePath, backupManifestPath, completeManifestHash, MARKDOWN_BACKUP_FORMAT, parseMarkdownBackupManifest, type MarkdownBackupAttachmentEntry, type MarkdownBackupManifest, type MarkdownBackupNoteEntry } from '@shared/backup-format'
import { LIMITS } from '@shared/constants'
import { deriveTitle } from '@shared/markdown-utils'
import { truncateText } from '@shared/text-utils'
import type { ImportResult } from '@shared/types'
import { sha256Hex } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { type UnzippedEntry } from '@shared/zip'
export function parseDate(value: string | undefined): number {
  if (!value) return 0
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : 0
}

export function validTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.min(Math.trunc(value), Date.now() + 5 * 60 * 1000)
    : 0
}

export function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000_000_000
    ? value
    : undefined
}

export function normalizeFolderSegment(value: string): string {
  const normalized = value
    .replace(/[\u0000-\u001f/\\]/g, '-')
    .trim()
  return truncateText(normalized, LIMITS.folderNameMaxLength).trim()
}

export function isExportBundlePath(path: string): boolean {
  const lower = path.toLowerCase()
  return lower === EXPORT_FILE || lower.endsWith(`/${EXPORT_FILE}`)
}

export function isBackupControlPath(path: string): boolean {
  const lower = path.toLowerCase()
  return isExportBundlePath(path) ||
    lower === 'manifest.json' || lower.endsWith('/manifest.json') ||
    lower === 'complete' || lower.endsWith('/complete') ||
    isMarkdownBackupControlPath(path)
}

export function isMarkdownBackupControlPath(path: string): boolean {
  return /(?:^|\/)snapshots\/\d{8}-\d{6}-\d{3}\/(?:manifest\.json|complete|readme\.txt)$/i.test(path)
}

export function isInkstoneBackupManifest(entry: UnzippedEntry): boolean {
  if (!/(?:^|\/)manifest\.json$/i.test(entry.path)) return false
  try {
    const raw = JSON.parse(new TextDecoder().decode(entry.data)) as unknown
    return isRecord(raw) && raw.format === MARKDOWN_BACKUP_FORMAT
  } catch {
    return false
  }
}

export async function selectCompleteZipBackup(entries: readonly UnzippedEntry[]): Promise<{
  manifest: MarkdownBackupManifest
  rootPrefix: string
  warning: string | null
} | null> {
  const byPath = new Map(entries.map((entry) => [entry.path.toLowerCase(), entry]))
  const candidates: Array<{
    entry: UnzippedEntry
    manifest: MarkdownBackupManifest
    rootPrefix: string
    complete: UnzippedEntry | undefined
  }> = []
  let manifestSeen = false
  const skipped: string[] = []

  for (const entry of entries) {
    if (!/(?:^|\/)manifest\.json$/i.test(entry.path)) continue
    const legacyPath = /(?:^|\/)snapshots\/\d{8}-\d{6}-\d{3}\/manifest\.json$/i.test(entry.path)
    const directory = entry.path.slice(0, entry.path.lastIndexOf('/') + 1)
    const siblingComplete = byPath.get(`${directory}complete`.toLowerCase())
    let raw: unknown
    try {
      raw = JSON.parse(new TextDecoder().decode(entry.data))
    } catch {
      if (legacyPath || siblingComplete) manifestSeen = true
      if (siblingComplete) throw new Error(`The completed backup has an invalid manifest: ${entry.path}`)
      continue
    }
    const declaresInkstone = isRecord(raw) && raw.format === MARKDOWN_BACKUP_FORMAT
    if (legacyPath || declaresInkstone) manifestSeen = true
    const manifest = parseMarkdownBackupManifest(raw)
    if (!manifest) {
      if (siblingComplete && declaresInkstone) {
        throw new Error(`The completed backup has an invalid or unsupported manifest: ${entry.path}`)
      }
      continue
    }
    const suffix = backupManifestPath(manifest.snapshot, manifest.version)
    if (!entry.path.toLowerCase().endsWith(suffix.toLowerCase())) {
      if (siblingComplete) throw new Error(`The backup manifest is in an invalid path: ${entry.path}`)
      continue
    }
    const rootPrefix = entry.path.slice(0, entry.path.length - suffix.length)
    candidates.push({
      entry,
      manifest,
      rootPrefix,
      complete: byPath.get(
        `${rootPrefix}${backupCompletePath(manifest.snapshot, manifest.version)}`.toLowerCase(),
      ),
    })
  }

  candidates.sort((a, b) => b.manifest.snapshot.localeCompare(a.manifest.snapshot))
  for (const { entry, manifest, rootPrefix, complete } of candidates) {
    if (!complete) {
      skipped.push(manifest.snapshot)
      continue
    }
    const declaredHash = completeManifestHash(new TextDecoder().decode(complete.data))
    const actualHash = await sha256Hex(entry.data)
    if (!declaredHash || declaredHash !== actualHash) {
      throw new Error(`The COMPLETE marker does not match ${entry.path}`)
    }
    return {
      manifest,
      rootPrefix,
      warning: skipped.length
        ? `A newer snapshot (${skipped[0]}) was incomplete, so the newest complete snapshot was restored instead`
        : null,
    }
  }

  if (manifestSeen) throw new Error('The ZIP contains an incomplete Inkstone backup without a valid COMPLETE marker')
  return null
}

export function collectAttachmentArchivePaths(raw: unknown, bundlePath: string): Set<string> {
  const expected = new Set<string>()
  if (!isRecord(raw) || !Array.isArray(raw.attachments)) return expected
  const base = bundleDirectory(bundlePath)
  for (const attachment of raw.attachments) {
    if (!isRecord(attachment) || typeof attachment.id !== 'string') {
      throw new Error('The attachment manifest contains an invalid entry')
    }
    const path = validateAttachmentArchivePath(attachment.path, attachment.id)
    expected.add(`${base}${path}`.toLowerCase())
  }
  return expected
}

export function mapBundleAttachmentEntries(
  entries: readonly UnzippedEntry[],
  bundlePath: string,
): Map<string, Uint8Array> {
  const base = bundleDirectory(bundlePath)
  const baseLower = base.toLowerCase()
  const mapped = new Map<string, Uint8Array>()
  for (const entry of entries) {
    if (!entry.path.toLowerCase().startsWith(baseLower)) continue
    mapped.set(entry.path.slice(base.length).toLowerCase(), entry.data)
  }
  return mapped
}

export function bundleDirectory(bundlePath: string): string {
  const slash = bundlePath.lastIndexOf('/')
  return slash >= 0 ? bundlePath.slice(0, slash + 1) : ''
}

export function validateAttachmentArchivePath(value: unknown, sourceId: string): string {
  if (typeof value !== 'string' || !value || value.length > 512 || value.includes('\\')) {
    throw new Error(`Invalid attachment path: ${sourceId}`)
  }
  const segments = value.split('/')
  if (
    segments.length !== 3 ||
    segments[0] !== 'attachments' ||
    segments[1] !== sourceId ||
    !segments[2] ||
    segments[2] === '.' ||
    segments[2] === '..' ||
    /[\u0000-\u001f]/.test(segments[2])
  ) {
    throw new Error(`Invalid attachment path: ${sourceId}`)
  }
  return value
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|txt)$/i.test(path)
}

export function isImportableEntryPath(path: string): boolean {
  return isMarkdownPath(path) || /\.(png|jpe?g|gif|webp|avif|svg|pdf)$/i.test(path)
}

export function isImportConflict(value: unknown): value is ImportConflict {
  return typeof value === 'string' && IMPORT_CONFLICTS.has(value as ImportConflict)
}

export function parseImportConflict(value: unknown): ImportConflict {
  if (value === null || value === undefined) return 'newer'
  if (isImportConflict(value)) return value
  throw ApiError.badRequest('conflict must be skip, newer, or duplicate')
}

export function importedBundleTitle(title: unknown, content: string): string {
  return typeof title === 'string'
    ? truncateText(title.trim(), LIMITS.titleMaxLength)
    : deriveTitle(content)
}

export function importedMarkdownTitle(
  meta: Record<string, string>,
  content: string,
  filenameFallback: string,
): string {
  return Object.prototype.hasOwnProperty.call(meta, 'title')
    ? truncateText(meta.title!.trim(), LIMITS.titleMaxLength)
    : deriveTitle(content, filenameFallback)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function sourceKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim()
  return key && key.length <= 128 ? key : undefined
}

export function addWarning(result: ImportResult, message: string): void {
  if (result.warnings.length < MAX_IMPORT_WARNINGS - 1) {
    result.warnings.push(truncateText(message, 600))
  } else if (result.warnings.length === MAX_IMPORT_WARNINGS - 1) {
    result.warnings.push('Additional import warnings were omitted')
  }
}

export interface ImportContext {
  /**
   * The account's D1 access, bound once per request.
   *
   * Every statement these helpers need lives in `transfer/store.ts`; the route validates, decides and
   * shapes the answer, and asks this object for rows.
   */
  store: TransferStore
  conflict?: ImportConflict
  byId?: Map<string, ExistingNoteIndex | null>
  folderCache: Map<string, string>
  result: ImportResult
  ftsEnabled: boolean
  attachmentEntries?: Map<string, Uint8Array>
  assets?: ObsidianAssetIndex
  /**
   * One note-count snapshot budgeting the whole request. The import route holds an
   * account-level lease for its duration, so re-counting per note is pure overhead.
   */
  quota?: NoteQuotaBudget
  /** Whether a music backup may overwrite the account's current settings. */
  restoreMusicSettings?: boolean
}

export interface SelectedImportFile {
  file: File
  path: string
}

export interface PlannedBackupFile extends SelectedImportFile {
  note?: MarkdownBackupNoteEntry
  attachment?: MarkdownBackupAttachmentEntry
}

export interface FolderImportMetadata {
  icon: string | null
  color: string | null
  position?: number
  createdAt?: number
  updatedAt?: number
}

export interface PreparedAttachmentCandidate {
  sourceId: string
  sourceNoteId: string | null
  filename: string
  reportedMime: string
  bytes: Uint8Array
  sha256: string
  createdAt: number
}

export async function existingAttachmentMatches(
  env: AppBindings['Bindings'],
  row: ExistingAttachmentRow,
  candidate: PreparedAttachmentCandidate,
): Promise<boolean> {
  if (row.size !== candidate.bytes.byteLength || row.sha256 !== candidate.sha256) return false
  // sha256/size were computed at persist time; re-downloading every matching
  // object to re-hash it doubles import transfer for no extra assurance.
  return hasAttachmentStorage(env, row.storage)
}

export async function prefetchExistingNoteIndexes(
  sourceIds: readonly string[],
  ctx: ImportContext,
): Promise<void> {
  if (!ctx.byId) ctx.byId = new Map()
  const uniqueNeeded = Array.from(new Set(sourceIds.filter((id) => !ctx.byId!.has(id))))
  if (!uniqueNeeded.length) return

  const found = await ctx.store.noteIndexesBySourceIds(uniqueNeeded)
  for (const [sourceId, note] of found) ctx.byId.set(sourceId, note)
  for (const id of uniqueNeeded) {
    if (!ctx.byId.has(id)) {
      ctx.byId.set(id, null)
    }
  }
}

export async function loadExistingNoteIndex(
  id: string,
  ctx: ImportContext,
): Promise<ExistingNoteIndex | null> {
  if (ctx.byId?.has(id)) return ctx.byId.get(id) ?? null
  const row = await ctx.store.noteIndexBySourceId(id)
  ctx.byId?.set(id, row ?? null)
  return row ?? null
}

export const EXPORT_FILE = 'inkstone-export.json'

export const EXPORT_FORMAT = 'inkstone-export'

export const IMPORT_CONFLICTS = new Set<ImportConflict>(['skip', 'newer', 'duplicate'])

export const MAX_IMPORT_WARNINGS = 100

export type ImportConflict = 'skip' | 'newer' | 'duplicate'
