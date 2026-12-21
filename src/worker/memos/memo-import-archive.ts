/** Memo archive unpacking, manifest checks and record parsing. */
import { MEMO_IMPORT_CHUNK_BYTES, MEMO_IMPORT_CONTENT_MAX_BYTES, MEMO_IMPORT_EXPANDED_MAX_BYTES, MEMO_IMPORT_EXPANSION_RATIO, MEMO_IMPORT_MANIFEST_MAX_BYTES, MEMO_IMPORT_MAX_ENTRIES, MEMO_IMPORT_RECORD_MAX_BYTES } from '@shared/memos/constants'
import { MEMO_EXPORT_MANIFEST_ENTRY, MemoExportFormatError, isMemoExportEntryPath, isMemoExportMediaType, isMemoExportSha256, parseMemoExportManifest, type MemoExportManifest } from '@shared/memos/export'
import type { MemoLocation, MemoSource, MemoState, MemoVisibility } from '@shared/memos/types'
import { unzipSync, type Unzipped } from 'fflate'
import type { Env } from '../env'
import { readAttachmentObject, selectAttachmentStorage } from '../attachments'
import { ApiError } from '../lib/errors'
import { parseFlomoHtml, parseFlomoJson, type ParsedFlomoArchive } from './flomo-import'
import { IssueLog, MemoImportError, RATIO_FLOOR_BYTES, RECORD_NAME_PATTERN, UTF8 } from './memo-import-types'
import { booleanAt, entryPathAt, invalid, isAbsoluteUri, nonEmptyStringAt, nonNegativeIntegerAt, objectAt, optionalArrayAt, optionalNumberAt, optionalStringAt, stagedPartKey, stringAt, timestampAt, tooLarge, uidAt, uidValue } from './memo-import-values'
import type { ImportSessionRow, ImportedAttachment, ImportedMemo, ParsedArchive } from './memo-import-types'
export async function readArchive(env: Env, session: ImportSessionRow): Promise<ParsedArchive> {
  return parseArchive(await readStagedArchive(env, session))
}

export async function readStagedArchive(env: Env, session: ImportSessionRow): Promise<Uint8Array> {
  const received = Number(session.received)
  const totalSize = Number(session.total_size)
  if (received !== totalSize) {
    throw new MemoImportError(
      409,
      'memo_import_conflict',
      `The upload is incomplete: received ${received} of ${totalSize} bytes`,
      { received, totalSize },
    )
  }
  const storage = selectAttachmentStorage(env)
  if (!storage) {
    throw new MemoImportError(
      503,
      'storage_unavailable',
      'Attachment storage is not configured. Bind R2 or Workers KV before importing.',
    )
  }
  const bytes = new Uint8Array(received)
  let offset = 0
  while (offset < received) {
    const length = Math.min(MEMO_IMPORT_CHUNK_BYTES, received - offset)
    const part = await readAttachmentObject(env, storage, stagedPartKey(session.storage_key, offset))
    if (!part || part.byteLength !== length) {
      throw new ApiError(500, 'internal', 'The staged upload is incomplete')
    }
    bytes.set(part, offset)
    offset += length
  }
  return bytes
}

export function flomoArchive(parsed: ParsedFlomoArchive, warnings: IssueLog): ParsedArchive {
  for (const warning of parsed.warnings) {
    warnings.add({ code: 'flomo_warning', path: 'flomo', message: warning })
  }
  return {
    manifest: parsed.manifest,
    memos: parsed.memos.map((memo) => ({
      uid: memo.uid,
      createTime: memo.createdAt,
      updateTime: memo.updatedAt,
      state: 'normal',
      visibility: 'private',
      pinned: false,
      contentPath: '',
      content: memo.content,
      contentCipher: null,
      encrypted: false,
      tags: memo.tags,
      source: 'import',
      location: null,
      space: null,
      parent: null,
      relations: [],
      attachments: [],
    })),
    attachmentCount: 0,
    warnings,
  }
}

export function parseArchive(bytes: Uint8Array): ParsedArchive {
  const warnings = new IssueLog()
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b
    && bytes[2] === 0x03 && bytes[3] === 0x04
  if (!isZip) {
    let text: string
    try {
      text = UTF8.decode(bytes)
    } catch {
      throw invalid('The flomo import is not valid UTF-8')
    }
    try {
      return flomoArchive(text.trimStart().startsWith('<') ? parseFlomoHtml(text) : parseFlomoJson(text), warnings)
    } catch (error) {
      if (error instanceof MemoImportError) throw error
      throw invalid(error instanceof Error ? error.message : 'The flomo import could not be read')
    }
  }
  const entries = unzipEntries(bytes)
  if (!entries[MEMO_EXPORT_MANIFEST_ENTRY]) {
    const htmlName = Object.keys(entries).find((name) => /\.html?$/i.test(name))
    const jsonName = Object.keys(entries).find((name) => /\.json$/i.test(name) && name !== MEMO_EXPORT_MANIFEST_ENTRY)
    const name = htmlName ?? jsonName
    if (!name) throw invalid('manifest.json is missing')
    const contentBytes = entries[name]!
    if (contentBytes.byteLength > MEMO_IMPORT_CONTENT_MAX_BYTES) {
      throw tooLarge(`${name} exceeds ${MEMO_IMPORT_CONTENT_MAX_BYTES} bytes`)
    }
    try {
      const text = UTF8.decode(contentBytes)
      return flomoArchive(htmlName ? parseFlomoHtml(text) : parseFlomoJson(text), warnings)
    } catch (error) {
      if (error instanceof MemoImportError) throw error
      throw invalid(error instanceof Error ? error.message : 'The flomo import could not be read')
    }
  }
  const manifest = parseManifest(entries)
  const memos: ImportedMemo[] = []
  const attachmentUids = new Set<string>()

  for (const name of Object.keys(entries)) {
    const match = RECORD_NAME_PATTERN.exec(name)
    if (!match) continue
    const expectedUid = match[1] ?? ''
    const record = parseMemoRecord(jsonEntry(entries, name, MEMO_IMPORT_RECORD_MAX_BYTES), name, entries, warnings)
    if (record.uid !== expectedUid) {
      throw invalid(`Memo record ${name} must use the memo UID as its file name`)
    }
    for (const attachment of record.attachments) {
      if (attachmentUids.has(attachment.uid)) {
        throw invalid(`Attachment ${attachment.uid} is referenced more than once`)
      }
      attachmentUids.add(attachment.uid)
    }
    memos.push(record)
  }

  const attachmentCount = memos.reduce(
    (total, memo) => total + memo.attachments.filter((attachment) => !attachment.external).length,
    0,
  )
  if (manifest.counts?.memos !== undefined && manifest.counts.memos !== memos.length) {
    warnings.add({
      code: 'manifest_count_mismatch',
      path: MEMO_EXPORT_MANIFEST_ENTRY,
      message: `The manifest counts ${manifest.counts.memos} memos but the archive holds ${memos.length}`,
    })
  }
  if (manifest.counts?.attachments !== undefined && manifest.counts.attachments !== attachmentCount) {
    warnings.add({
      code: 'manifest_count_mismatch',
      path: MEMO_EXPORT_MANIFEST_ENTRY,
      message: `The manifest counts ${manifest.counts.attachments} attachments but the archive holds ${attachmentCount}`,
    })
  }

  return { manifest, memos, attachmentCount, warnings }
}

export function unzipEntries(bytes: Uint8Array): Unzipped {
  let entries = 0
  let expandedTotal = 0
  let compressedTotal = 0
  const names = new Set<string>()
  try {
    const result = unzipSync(bytes, {
      filter: (file) => {
        entries += 1
        if (entries > MEMO_IMPORT_MAX_ENTRIES) {
          throw tooLarge(`The archive holds more than ${MEMO_IMPORT_MAX_ENTRIES} entries`)
        }
        const directory = file.name.endsWith('/')
        const name = directory ? file.name.slice(0, -1) : file.name
        if (!name || !isMemoExportEntryPath(name)) {
          throw invalid(`Unsafe archive entry name: ${file.name}`)
        }
        if (names.has(file.name)) throw invalid(`Duplicate archive entry name: ${file.name}`)
        names.add(file.name)
        if (file.compression !== 0 && file.compression !== 8) {
          throw invalid(`Unsupported compression method ${file.compression} in ${file.name}`)
        }
        checkEntrySize(file.name, file.originalSize)
        expandedTotal += file.originalSize
        if (expandedTotal > MEMO_IMPORT_EXPANDED_MAX_BYTES) {
          throw tooLarge(`The archive expands past ${MEMO_IMPORT_EXPANDED_MAX_BYTES} bytes`)
        }
        compressedTotal += file.size
        if (
          file.originalSize > RATIO_FLOOR_BYTES
          && file.originalSize > file.size * MEMO_IMPORT_EXPANSION_RATIO
        ) {
          throw tooLarge(`Archive entry ${file.name} expands beyond the allowed ratio`)
        }
        return !directory
      },
    })
    if (
      expandedTotal > RATIO_FLOOR_BYTES
      && expandedTotal > compressedTotal * MEMO_IMPORT_EXPANSION_RATIO
    ) {
      throw tooLarge('The archive expands beyond the allowed ratio')
    }
    return result
  } catch (error) {
    if (error instanceof MemoImportError) throw error
    throw invalid('The archive could not be read as a ZIP file')
  }
}

export function checkEntrySize(name: string, size: number): void {
  if (name === MEMO_EXPORT_MANIFEST_ENTRY) {
    if (size > MEMO_IMPORT_MANIFEST_MAX_BYTES) {
      throw tooLarge(`manifest.json exceeds ${MEMO_IMPORT_MANIFEST_MAX_BYTES} bytes`)
    }
    return
  }
  if (RECORD_NAME_PATTERN.test(name)) {
    if (size > MEMO_IMPORT_RECORD_MAX_BYTES) {
      throw tooLarge(`${name} exceeds ${MEMO_IMPORT_RECORD_MAX_BYTES} bytes`)
    }
    return
  }
  if (size > MEMO_IMPORT_CONTENT_MAX_BYTES) {
    throw tooLarge(`${name} exceeds ${MEMO_IMPORT_CONTENT_MAX_BYTES} bytes`)
  }
}

export function parseManifest(entries: Unzipped): MemoExportManifest {
  const bytes = entries[MEMO_EXPORT_MANIFEST_ENTRY]
  if (!bytes) throw invalid('manifest.json is missing')
  if (bytes.byteLength > MEMO_IMPORT_MANIFEST_MAX_BYTES) {
    throw tooLarge(`manifest.json exceeds ${MEMO_IMPORT_MANIFEST_MAX_BYTES} bytes`)
  }
  try {
    return parseMemoExportManifest(jsonEntry(entries, MEMO_EXPORT_MANIFEST_ENTRY, MEMO_IMPORT_MANIFEST_MAX_BYTES))
  } catch (error) {
    if (error instanceof MemoExportFormatError) throw invalid(error.message)
    throw error
  }
}

export function jsonEntry(entries: Unzipped, name: string, maxBytes: number): unknown {
  const bytes = entries[name]
  if (!bytes) throw invalid(`${name} is missing`)
  if (bytes.byteLength > maxBytes) throw tooLarge(`${name} exceeds ${maxBytes} bytes`)
  let text: string
  try {
    text = UTF8.decode(bytes)
  } catch {
    throw invalid(`${name} is not valid UTF-8`)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw invalid(`${name} is not valid JSON`)
  }
}

export function parseMemoRecord(
  value: unknown,
  path: string,
  entries: Unzipped,
  warnings: IssueLog,
): ImportedMemo {
  const root = objectAt(value, path)
  const uid = uidAt(root, 'uid', `${path}.uid`)
  stringAt(root, 'creator', `${path}.creator`)
  const createTime = timestampAt(root, 'createTime', `${path}.createTime`)
  const updateTime = timestampAt(root, 'updateTime', `${path}.updateTime`)
  const state = stateAt(root, path, warnings)
  const visibility = visibilityAt(root, path, warnings)
  const pinned = booleanAt(root, 'pinned', `${path}.pinned`)
  const encrypted = root.encrypted === undefined ? false : booleanAt(root, 'encrypted', `${path}.encrypted`)
  const contentPath = entryPathAt(root, 'contentPath', `${path}.contentPath`)
  const contentBytes = entries[contentPath]
  if (!contentBytes) throw invalid(`Memo ${uid} content file ${contentPath} is missing`)
  if (contentBytes.byteLength > MEMO_IMPORT_CONTENT_MAX_BYTES) {
    throw tooLarge(`Memo ${uid} content exceeds ${MEMO_IMPORT_CONTENT_MAX_BYTES} bytes`)
  }
  let decodedContent: string
  try {
    decodedContent = UTF8.decode(contentBytes)
  } catch {
    throw invalid(`Memo ${uid} content is not valid UTF-8`)
  }
  const tagValues = optionalArrayAt(root, 'tags', `${path}.tags`)
  const tags = tagValues?.map((value, index) => {
    if (typeof value !== 'string' || !value) throw invalid(`${path}.tags[${index}] must be a non-empty string`)
    return value
  }) ?? []

  return {
    uid,
    createTime,
    updateTime,
    state,
    visibility,
    pinned,
    contentPath,
    content: encrypted ? '' : decodedContent,
    contentCipher: encrypted ? decodedContent : null,
    encrypted,
    tags,
    source: sourceAt(root, path),
    location: locationAt(root, path, warnings),
    space: spaceAt(root, path),
    parent: root.parent === undefined ? null : uidValue(root.parent, `${path}.parent`),
    relations: relationsAt(root, path, warnings),
    attachments: attachmentsAt(root, path, entries),
  }
}

export function sourceAt(root: Record<string, unknown>, path: string): MemoSource {
  if (root.source === undefined) return 'import'
  if (root.source === 'web' || root.source === 'share' || root.source === 'api'
    || root.source === 'import' || root.source === 'assistant') return root.source
  throw invalid(`${path}.source must be web, share, api, import, or assistant`)
}

export function stateAt(root: Record<string, unknown>, path: string, warnings: IssueLog): MemoState {
  const value = stringAt(root, 'state', `${path}.state`)
  if (value === 'NORMAL') return 'normal'
  if (value === 'ARCHIVED') return 'archived'
  warnings.add({
    code: 'unknown_state',
    path,
    message: `Unknown state ${value}; the memo was imported as NORMAL`,
  })
  return 'normal'
}

export function visibilityAt(
  root: Record<string, unknown>,
  path: string,
  warnings: IssueLog,
): MemoVisibility {
  const value = stringAt(root, 'visibility', `${path}.visibility`)
  if (value === 'PRIVATE') return 'private'
  if (value === 'PROTECTED') return 'protected'
  if (value === 'PUBLIC') return 'public'
  if (value === 'SPACE') {
    if (root.space === undefined) {
      warnings.add({
        code: 'space_missing',
        path,
        message: 'The memo has SPACE visibility without a Space; it was imported as PRIVATE',
      })
    }
    return 'private'
  }
  warnings.add({
    code: 'unknown_visibility',
    path,
    message: `Unknown visibility ${value}; the memo was imported as PRIVATE`,
  })
  return 'private'
}

export function locationAt(
  root: Record<string, unknown>,
  path: string,
  warnings: IssueLog,
): MemoLocation | null {
  if (root.location === undefined) return null
  const location = objectAt(root.location, `${path}.location`)
  const placeholder = optionalStringAt(location, 'placeholder', `${path}.location.placeholder`)
  const latitude = optionalNumberAt(location, 'latitude', `${path}.location.latitude`)
  const longitude = optionalNumberAt(location, 'longitude', `${path}.location.longitude`)
  if (latitude === undefined || longitude === undefined) {
    warnings.add({
      code: 'location_incomplete',
      path,
      message: 'The location is missing coordinates and was not imported',
    })
    return null
  }
  if (latitude < -90 || latitude > 90) {
    throw invalid(`${path}.location.latitude must be between -90 and 90`)
  }
  if (longitude < -180 || longitude > 180) {
    throw invalid(`${path}.location.longitude must be between -180 and 180`)
  }
  return { placeholder: placeholder ?? '', latitude, longitude }
}

export function spaceAt(root: Record<string, unknown>, path: string): { uid: string; title: string | null } | null {
  if (root.space === undefined) return null
  const space = objectAt(root.space, `${path}.space`)
  return {
    uid: uidAt(space, 'uid', `${path}.space.uid`),
    title: optionalStringAt(space, 'title', `${path}.space.title`) ?? null,
  }
}

export function relationsAt(
  root: Record<string, unknown>,
  path: string,
  warnings: IssueLog,
): string[] {
  const values = optionalArrayAt(root, 'relations', `${path}.relations`)
  if (!values) return []
  const relations: string[] = []
  for (let index = 0; index < values.length; index++) {
    const relationPath = `${path}.relations[${index}]`
    const relation = objectAt(values[index], relationPath)
    const type = stringAt(relation, 'type', `${relationPath}.type`)
    const memo = uidAt(relation, 'memo', `${relationPath}.memo`)
    if (type !== 'REFERENCE') {
      warnings.add({
        code: 'unknown_relation_type',
        path: relationPath,
        message: `Unknown relation type ${type}; the relation was skipped`,
      })
      continue
    }
    relations.push(memo)
  }
  return relations
}

export function attachmentsAt(
  root: Record<string, unknown>,
  path: string,
  entries: Unzipped,
): ImportedAttachment[] {
  const values = optionalArrayAt(root, 'attachments', `${path}.attachments`)
  if (!values) return []
  return values.map((value, index) => attachmentAt(value, `${path}.attachments[${index}]`, entries))
}

export function attachmentAt(value: unknown, path: string, entries: Unzipped): ImportedAttachment {
  const attachment = objectAt(value, path)
  const uid = uidAt(attachment, 'uid', `${path}.uid`)
  const filename = nonEmptyStringAt(attachment, 'filename', `${path}.filename`)
  const mime = stringAt(attachment, 'type', `${path}.type`)
  if (!isMemoExportMediaType(mime)) {
    throw invalid(`${path}.type must be an IANA media type`)
  }
  if (filename.length > 1024) throw invalid(`${path}.filename is too long`)
  const size = nonNegativeIntegerAt(attachment, 'size', `${path}.size`)
  const createTime = timestampAt(attachment, 'createTime', `${path}.createTime`)
  const entryPath = optionalStringAt(attachment, 'path', `${path}.path`)
  const externalLink = optionalStringAt(attachment, 'externalLink', `${path}.externalLink`)
  const sha256 = optionalStringAt(attachment, 'sha256', `${path}.sha256`)

  if (entryPath !== undefined) {
    if (!isMemoExportEntryPath(entryPath)) {
      throw invalid(`${path}.path must be a safe archive entry path`)
    }
    if (externalLink !== undefined) {
      throw invalid(`${path} must carry either path or externalLink, not both`)
    }
    if (sha256 === undefined || !isMemoExportSha256(sha256)) {
      throw invalid(`${path}.sha256 must be a lowercase SHA-256 digest`)
    }
    const bytes = entries[entryPath]
    if (!bytes) throw invalid(`Attachment ${uid} entry ${entryPath} is missing`)
    return {
      uid,
      filename,
      mime,
      size,
      createTime,
      sha256,
      bytes,
      external: false,
    }
  }

  if (externalLink === undefined || !isAbsoluteUri(externalLink)) {
    throw invalid(`${path}.externalLink must be an absolute URI`)
  }
  if (sha256 !== undefined) throw invalid(`${path}.sha256 is not allowed for an external attachment`)
  return {
    uid,
    filename,
    mime,
    size,
    createTime,
    sha256: null,
    bytes: null,
    external: true,
  }
}
