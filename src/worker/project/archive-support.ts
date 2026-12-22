import { strFromU8, unzipSync, zipSync, type Unzipped } from 'fflate'
import { z } from 'zod'
import type { ProjectAttachment, ProjectBoardBundle } from '@shared/project/model'
import {
  ProjectArchiveHeaderSchema,
  type ProjectArchiveAttachment,
  type ProjectArchiveLine,
} from '@shared/project/archive'
import { projectArchiveLinesToImport, projectBundleToArchiveLines } from '@shared/project/archive-mapping'
import { PROJECT_LIMITS } from '@shared/project/limits'
import { ApiError } from '../lib/errors'
import { type ProjectArchiveDownload, type ProjectArchiveEntry } from './archive-export'
import { listBoardLinks } from './enhance'
import { listBoardAttachments } from './files'
import { projectParentMapHasCycle } from '@shared/project/hierarchy'
import {
  ProjectBoardCreateSchema,
  ProjectCardCreateSchema,
  ProjectCommentCreateSchema,
  ProjectContentCreateSchema,
  ProjectContentFieldsSchema,
  ProjectPropertyOptionSchema,
  ProjectPropertySchema,
  ProjectViewCreateSchema,
} from '@shared/project/validation'
const ARCHIVE_MAX_BYTES = 32 * 1024 * 1024
const ARCHIVE_MAX_FILES = 100
const ARCHIVE_MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
const ARCHIVE_MAX_CONTENTS = 20000
const ARCHIVE_MAX_COMMENTS = 20000
const ARCHIVE_MAX_LINKS = 40000
const ARCHIVE_MAX_ATTACHMENTS = 500
const ARCHIVE_MEMORY_FALLBACK_MAX_BYTES = 4 * 1024 * 1024
const ARCHIVE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const isArchiveId = (value: string): boolean => ARCHIVE_ID_PATTERN.test(value)
const archiveIdSchema = z.string().refine(isArchiveId, 'invalid id')
const archiveBoardSchema = ProjectBoardCreateSchema.omit({ id: true })
const archivePropertySchema = ProjectPropertySchema.extend({
  id: archiveIdSchema,
  options: z.array(ProjectPropertyOptionSchema.extend({ id: archiveIdSchema })).max(PROJECT_LIMITS.optionsPerProperty),
})
const archiveValueMap = z.record(archiveIdSchema, z.string().max(PROJECT_LIMITS.fieldsRunes))
  .refine((values) => Object.keys(values).length <= PROJECT_LIMITS.propertiesPerBoard, 'too many values')
const archiveCardSchema = ProjectCardCreateSchema.omit({ id: true }).extend({
  parentId: z.union([archiveIdSchema, z.literal('')]).default(''),
  values: archiveValueMap,
})
const archiveViewSchema = ProjectViewCreateSchema.omit({ id: true })
const archiveContentSchema = ProjectContentCreateSchema.omit({ id: true }).extend({
  fields: ProjectContentFieldsSchema.extend({ attachmentId: archiveIdSchema.optional() }),
})
const archiveCommentSchema = ProjectCommentCreateSchema.omit({ id: true })

/** The two places a project file can live, passed in so the archive logic stays binding-free. */
export interface ProjectArchiveStorage {
  r2?: R2Bucket
  kv?: KVNamespace
}

function attachmentPath(boardId: string, attachmentId: string): string {
  return `${boardId}/files/${attachmentId}`
}

async function readProjectFile(storage: ProjectArchiveStorage, attachment: ProjectAttachment): Promise<Uint8Array | null> {
  if (attachment.storage === 'kv') {
    const bytes = await storage.kv?.get(attachment.objectKey, 'arrayBuffer')
    return bytes ? new Uint8Array(bytes) : null
  }
  const object = await storage.r2?.get(attachment.objectKey)
  return object ? new Uint8Array(await object.arrayBuffer()) : null
}

export async function writeProjectFile(
  storage: ProjectArchiveStorage,
  kind: ProjectAttachment['storage'],
  key: string,
  bytes: Uint8Array,
  mime: string,
): Promise<boolean> {
  if (kind === 'kv') {
    if (!storage.kv) return false
    await storage.kv.put(key, bytes, { metadata: { contentType: mime } })
    return true
  }
  if (!storage.r2) return false
  await storage.r2.put(key, bytes, { httpMetadata: { contentType: mime } })
  return true
}

export async function deleteProjectFile(storage: ProjectArchiveStorage, kind: ProjectAttachment['storage'], key: string): Promise<void> {
  if (kind === 'kv') await storage.kv?.delete(key)
  else await storage.r2?.delete(key)
}

function archiveId(value: string, label: string): string {
  if (!isArchiveId(value)) throw ApiError.badRequest(`${label} has an invalid id`)
  return value
}

function assertUniqueArchiveIds(entities: readonly { id: string }[], label: string): void {
  if (new Set(entities.map((entity) => entity.id)).size !== entities.length) {
    throw ApiError.badRequest(`archive ${label} ids must be unique`)
  }
}

function assertZipBudget(bytes: Uint8Array): void {
  if (bytes.length > ARCHIVE_MAX_BYTES) throw ApiError.tooLarge('archive is too large')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let eocd = -1
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557 - 22); at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) { eocd = at; break }
  }
  if (eocd < 0) return
  const count = view.getUint16(eocd + 10, true)
  const offset = view.getUint32(eocd + 16, true)
  if (count === 0xffff || offset === 0xffffffff || count > ARCHIVE_MAX_FILES) throw ApiError.tooLarge('archive has too many files')
  let at = offset
  let total = 0
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw ApiError.badRequest('archive directory is invalid')
    const compressed = view.getUint32(at + 20, true)
    const size = view.getUint32(at + 24, true)
    if (compressed === 0xffffffff || size === 0xffffffff) throw ApiError.tooLarge('zip64 archives are not supported')
    total += size
    if (total > ARCHIVE_MAX_UNCOMPRESSED_BYTES) throw ApiError.tooLarge('archive expands beyond the allowed size')
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
}

export function archiveFiles(bytes: Uint8Array): Unzipped | null {
  assertZipBudget(bytes)
  try { return unzipSync(bytes) } catch { return null }
}

export function assertCompleteBundle(bundle: ProjectBoardBundle): void {
  if (bundle.contentsTruncated || bundle.commentsTruncated) {
    throw ApiError.tooLarge('Archive export is incomplete because the board exceeds the bundle row limit')
  }
}

export function zipArchive(entries: Record<string, Uint8Array>): Uint8Array {
  if (Object.keys(entries).length > ARCHIVE_MAX_FILES) throw ApiError.tooLarge('Archive has too many files')
  const uncompressed = Object.values(entries).reduce((total, bytes) => total + bytes.byteLength, 0)
  if (uncompressed > ARCHIVE_MAX_UNCOMPRESSED_BYTES) throw ApiError.tooLarge('Archive expands beyond the allowed size')
  const bytes = zipSync(entries)
  if (bytes.byteLength > ARCHIVE_MAX_BYTES) throw ApiError.tooLarge('Archive is too large')
  return bytes
}

export const ARCHIVE_WRITE_LIMITS = {
  maxFiles: ARCHIVE_MAX_FILES,
  maxBytes: ARCHIVE_MAX_BYTES,
  maxUncompressedBytes: ARCHIVE_MAX_UNCOMPRESSED_BYTES,
}

export function assertMemoryFallbackBudget(bytes: number): void {
  if (bytes > ARCHIVE_MEMORY_FALLBACK_MAX_BYTES) {
    throw ApiError.tooLarge('Archive export requires R2 storage for large archives')
  }
}

export async function* byteChunks(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes
}

export function bytesDownload(bytes: Uint8Array): ProjectArchiveDownload {
  return {
    size: bytes.byteLength,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    }),
  }
}

export function assertArchiveVersion(files: Unzipped): void {
  const raw = files['version.json']
  if (!raw) return
  let parsed: unknown
  try {
    parsed = JSON.parse(strFromU8(raw))
  } catch {
    throw ApiError.badRequest('archive version.json is invalid')
  }
  if (!ProjectArchiveHeaderSchema.safeParse(parsed).success) {
    throw ApiError.badRequest('archive version.json is invalid')
  }
}

export function assertArchiveImport(imported: ReturnType<typeof projectArchiveLinesToImport>): void {
  archiveId(imported.board.id, 'board')
  const boardInput = archiveBoardSchema.safeParse({
    title: imported.board.title,
    description: imported.board.description,
    icon: imported.board.icon,
    showDescription: imported.board.showDescription,
    type: imported.board.type,
    minimumRole: imported.board.minimumRole,
    isTemplate: imported.board.isTemplate,
  })
  if (!boardInput.success) throw ApiError.badRequest('archive board or property schema is invalid')
  if (imported.cards.length > PROJECT_LIMITS.cardsPerBoard) throw ApiError.conflict('PROJECT_MAX_CARDS_PER_BOARD')
  if (imported.views.length > PROJECT_LIMITS.viewsPerBoard) throw ApiError.conflict('PROJECT_MAX_VIEWS_PER_BOARD')
  if (imported.properties.length > PROJECT_LIMITS.propertiesPerBoard) throw ApiError.conflict('PROJECT_MAX_BOARD_PROPERTIES')
  if (imported.contents.length > ARCHIVE_MAX_CONTENTS || imported.comments.length > ARCHIVE_MAX_COMMENTS) {
    throw ApiError.tooLarge('archive has too many rows')
  }
  if (imported.attachments.length > ARCHIVE_MAX_ATTACHMENTS) throw ApiError.tooLarge('archive has too many files')
  assertUniqueArchiveIds(imported.properties, 'property')
  assertUniqueArchiveIds(imported.cards, 'card')
  assertUniqueArchiveIds(imported.views, 'view')
  assertUniqueArchiveIds(imported.contents, 'content')
  assertUniqueArchiveIds(imported.comments, 'comment')
  assertUniqueArchiveIds(imported.attachments, 'attachment')
  const attachmentIds = new Set(imported.attachments.map((attachment) => attachment.id))
  const propertyIds = new Set<string>()
  for (const property of imported.properties) {
    archiveId(property.id, 'property')
    if (!archivePropertySchema.safeParse(property).success || property.type === 'unknown') {
      throw ApiError.badRequest('archive property schema is invalid')
    }
    if (new Set(property.options.map((option) => option.id)).size !== property.options.length) {
      throw ApiError.badRequest('archive property option ids must be unique')
    }
    propertyIds.add(property.id)
  }
  const cardIds = new Set<string>()
  for (const card of imported.cards) {
    archiveId(card.id, 'card')
    if (!archiveCardSchema.safeParse({
      parentId: card.parentId,
      title: card.title,
      icon: card.icon,
      isTemplate: card.isTemplate,
      values: card.values,
      recurrence: card.recurrence,
    }).success) throw ApiError.badRequest('archive card schema is invalid')
    if (Object.keys(card.values).some((propertyId) => !propertyIds.has(propertyId))) {
      throw ApiError.badRequest('archive card value references an unknown property')
    }
    cardIds.add(card.id)
  }
  for (const view of imported.views) {
    archiveId(view.id, 'view')
    if (!archiveViewSchema.safeParse(view).success) throw ApiError.badRequest('archive view schema is invalid')
  }
  for (const content of imported.contents) {
    archiveId(content.id, 'content')
    if (!cardIds.has(content.cardId)) throw ApiError.badRequest('archive content references an unknown card')
    if (content.fields.attachmentId && !attachmentIds.has(content.fields.attachmentId)) {
      throw ApiError.badRequest('archive content references an unknown attachment')
    }
    if (!archiveContentSchema.safeParse(content).success) throw ApiError.badRequest('archive content schema is invalid')
  }
  for (const comment of imported.comments) {
    archiveId(comment.id, 'comment')
    if (!cardIds.has(comment.cardId)) throw ApiError.badRequest('archive comment references an unknown card')
    if (!archiveCommentSchema.safeParse({ body: comment.body }).success) {
      throw ApiError.badRequest('archive comment schema is invalid')
    }
  }
  for (const card of imported.cards) {
    if (card.parentId && !cardIds.has(card.parentId)) throw ApiError.badRequest('archive card references an unknown parent')
    if (card.parentId === card.id) throw ApiError.badRequest('archive card is its own parent')
  }
  if (projectParentMapHasCycle(imported.cards)) throw ApiError.badRequest('archive card hierarchy contains a cycle')
  for (const attachment of imported.attachments) {
    archiveId(attachment.id, 'attachment')
    if (attachment.cardId && !cardIds.has(attachment.cardId)) throw ApiError.badRequest('archive file references an unknown card')
    if (!attachment.path.startsWith(`${imported.board.id}/files/`) || attachment.path.includes('..')) {
      throw ApiError.badRequest('archive file path is outside the board directory')
    }
    if (attachment.size > ARCHIVE_MAX_BYTES) throw ApiError.tooLarge('archive file is too large')
  }
  if (imported.links.length > ARCHIVE_MAX_LINKS) throw ApiError.tooLarge('archive has too many links')
  for (const link of imported.links) {
    if (!cardIds.has(link.fromCardId) || !cardIds.has(link.toCardId)) {
      throw ApiError.badRequest('archive link references an unknown card')
    }
    if (link.fromCardId === link.toCardId) throw ApiError.badRequest('archive link is a self edge')
  }
}

export async function collectArchiveAttachments(
  db: D1Database,
  storage: ProjectArchiveStorage,
  boardId: string,
  files?: Record<string, Uint8Array>,
): Promise<ProjectArchiveAttachment[]> {
  const out: ProjectArchiveAttachment[] = []
  const attachments = await listBoardAttachments(db, boardId, undefined, PROJECT_LIMITS.attachmentsPerBoard + 1)
  if (attachments.length > PROJECT_LIMITS.attachmentsPerBoard) throw ApiError.tooLarge('Board attachment quota exceeded')
  for (const attachment of attachments) {
    let size = attachment.size
    if (files) {
      const bytes = await readProjectFile(storage, attachment)
      if (!bytes) throw ApiError.badRequest(`Archive file bytes are unavailable: ${attachment.id}`)
      size = bytes.byteLength
      files[attachmentPath(boardId, attachment.id)] = bytes
    }
    out.push({
      id: attachment.id, cardId: attachment.cardId ?? '', filename: attachment.filename, mime: attachment.mime,
      size, storage: attachment.storage, width: attachment.width, height: attachment.height, path: attachmentPath(boardId, attachment.id),
    })
  }
  return out
}

async function* projectFileChunks(storage: ProjectArchiveStorage, attachment: ProjectAttachment, onSize: (size: number) => void): AsyncGenerator<Uint8Array> {
  let stream: ReadableStream<Uint8Array> | null
  if (attachment.storage === 'kv') {
    stream = await storage.kv?.get(attachment.objectKey, 'stream') ?? null
  } else {
    const object = await storage.r2?.get(attachment.objectKey)
    stream = object?.body ?? null
  }
  if (!stream) throw ApiError.badRequest(`Archive file bytes are unavailable: ${attachment.id}`)
  let size = 0
  for await (const chunk of stream) {
    size += chunk.byteLength
    yield chunk
  }
  onSize(size)
}

async function* archiveLineChunks(lines: readonly ProjectArchiveLine[]): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder()
  for (const line of lines) yield encoder.encode(`${JSON.stringify(line)}\n`)
}

export async function* boardArchiveEntries(
  db: D1Database,
  storage: ProjectArchiveStorage,
  bundle: ProjectBoardBundle,
): AsyncGenerator<ProjectArchiveEntry> {
  const attachments = await collectArchiveAttachments(db, storage, bundle.board.id)
  const sources = new Map((await listBoardAttachments(db, bundle.board.id, undefined, PROJECT_LIMITS.attachmentsPerBoard)).map((entry) => [entry.id, entry]))
  for (const attachment of attachments) {
    const source = sources.get(attachment.id)
    if (!source) throw ApiError.badRequest(`Archive file bytes are unavailable: ${attachment.id}`)
    yield { name: attachment.path, chunks: projectFileChunks(storage, source, (size) => { attachment.size = size }) }
  }
  const lines = projectBundleToArchiveLines(bundle, await listBoardLinks(db, bundle.board.id), attachments)
  yield { name: `${bundle.board.id}/board.jsonl`, chunks: archiveLineChunks(lines) }
}
