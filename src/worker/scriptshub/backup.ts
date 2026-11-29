/** ScriptsHub's rows and asset bytes in the account-wide ZIP and JSON backups. */
import { publicationPathProblem } from '@shared/scriptshub/path'
import { sensitiveScriptKinds } from '@shared/scriptshub/sensitive'
import type { Env } from '../env'
import { isValidId } from '../lib/id'
import { sha256Hex } from '../lib/encoding'

export const SCRIPTSHUB_BACKUP_FORMAT = 'inkstone-scriptshub-backup'
export const SCRIPTSHUB_BACKUP_VERSION = 1 as const
export const SCRIPTSHUB_BACKUP_ASSET_BUDGET = 40 * 1024 * 1024

const ASSET_MAX_BYTES = 10 * 1024 * 1024
const MAX_SNIPPETS = 20_000
const MAX_FILES = 100_000
const MAX_REVISIONS = 100_000
const MAX_ASSETS = 20_000
const MAX_ROWS = 200_000
const STAGE_BATCH_ROWS = 20
const MAX_D1_VALUE_BYTES = 1_900_000

type Row = Record<string, unknown>
type TableName = typeof TABLES[number]

interface TableSpec {
  columns: readonly string[]
  keys: readonly string[]
  max: number
}

/** Parents precede children on restore; the reverse order clears them. */
const TABLES = [
  'scriptshub_folders',
  'scriptshub_tags',
  'scriptshub_snippets',
  'scriptshub_files',
  'scriptshub_snippet_tags',
  'scriptshub_revisions',
  'scriptshub_publications',
  'scriptshub_assets',
] as const

const SPECS: Readonly<Record<TableName, TableSpec>> = {
  scriptshub_folders: {
    columns: ['id', 'parent_id', 'name', 'position', 'icon', 'color', 'created_at', 'updated_at'],
    keys: ['id'], max: 20_000,
  },
  scriptshub_tags: {
    columns: ['id', 'name', 'parent_id', 'color', 'created_at', 'updated_at'],
    keys: ['id'], max: 20_000,
  },
  scriptshub_snippets: {
    columns: ['id', 'title', 'description', 'folder_id', 'language', 'source_url', 'notes', 'is_favorite',
      'is_pinned', 'is_deprecated', 'copy_count', 'download_count', 'rev', 'row_version', 'content_safe',
      'history_safe', 'file_count', 'char_count', 'preview', 'created_at', 'updated_at', 'last_used_at', 'deleted_at'],
    keys: ['id'], max: MAX_SNIPPETS,
  },
  scriptshub_files: {
    columns: ['id', 'snippet_id', 'name', 'language', 'content', 'position', 'created_at', 'updated_at'],
    keys: ['id'], max: MAX_FILES,
  },
  scriptshub_snippet_tags: {
    columns: ['snippet_id', 'tag_id'], keys: ['snippet_id', 'tag_id'], max: MAX_ROWS,
  },
  scriptshub_revisions: {
    columns: ['snippet_id', 'version', 'title', 'description', 'files_json', 'file_count', 'char_count',
      'diff_stat', 'source', 'is_protected', 'created_at'],
    keys: ['snippet_id', 'version'], max: MAX_REVISIONS,
  },
  scriptshub_publications: {
    columns: ['id', 'snippet_id', 'file_id', 'path', 'is_enabled', 'visibility', 'allow_versions',
      'expires_at', 'created_at', 'updated_at', 'last_served_at'],
    keys: ['id'], max: MAX_FILES,
  },
  scriptshub_assets: {
    columns: ['id', 'snippet_id', 'file_name', 'content_type', 'byte_size', 'created_at'],
    keys: ['id'], max: MAX_ASSETS,
  },
}

export interface ScriptsHubBackupDocument {
  format: typeof SCRIPTSHUB_BACKUP_FORMAT
  version: typeof SCRIPTSHUB_BACKUP_VERSION
  exportedAt: string
  tables: Record<TableName, Row[]>
  missingAssets: string[]
}

export interface ScriptsHubRestoreSummary {
  rows: Readonly<Record<TableName, number>>
  missingAssets: string[]
}

const encoder = new TextEncoder()

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  if (value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('The ScriptsHub backup contains invalid asset base64')
  }
  let binary: string
  try { binary = atob(value) } catch { throw new Error('The ScriptsHub backup contains invalid asset base64') }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function record(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || value.length > max) throw new Error(`The ScriptsHub backup has an invalid ${label}`)
  return value
}

function nonEmptyText(value: unknown, max: number, label: string): string {
  const result = text(value, max, label)
  if (!result.trim()) throw new Error(`The ScriptsHub backup has an invalid ${label}`)
  return result
}

function optionalText(value: unknown, max: number, label: string): string | null {
  return value === null || value === undefined ? null : text(value, max, label)
}

function id(value: unknown, label = 'id'): string {
  if (typeof value !== 'string' || !isValidId(value)) throw new Error(`The ScriptsHub backup has an invalid ${label}`)
  return value
}

function optionalId(value: unknown, label: string): string | null {
  return value === null || value === undefined ? null : id(value, label)
}

function integer(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`The ScriptsHub backup has an invalid ${label}`)
  }
  return value
}

function stamp(value: unknown, label: string): number {
  return integer(value, 0, Date.UTC(9999, 11, 31, 23, 59, 59), label)
}

function optionalStamp(value: unknown, label: string): number | null {
  return value === null || value === undefined ? null : stamp(value, label)
}

function flag(value: unknown, label: string): number {
  return integer(value, 0, 1, label)
}

function color(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const result = text(value, 9, 'colour')
  if (!/^#[0-9a-f]{3,8}$/i.test(result)) throw new Error('The ScriptsHub backup has an invalid colour')
  return result
}

function assetObjectKey(userId: string, assetId: string, mime: string, filename: string): string {
  const extension = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : ''
  const folder = mime.startsWith('image/') ? 'images' : 'files'
  return `scriptshub/${folder}/${userId}/${assetId}${extension ? `.${extension}` : ''}`
}

/** Null means the account never used ScriptsHub, so an archive must not clear it on restore. */
export async function readBackupScriptsHub(env: Env, userId: string): Promise<string | null> {
  const tables = {} as Record<TableName, Row[]>
  let total = 0
  for (const table of TABLES) {
    const spec = SPECS[table]
    const columns = table === 'scriptshub_assets' ? [...spec.columns, 'r2_key'] : spec.columns
    const { results } = await env.DB.prepare(
      `SELECT ${columns.join(', ')} FROM ${table} WHERE user_id = ?1 ORDER BY ${spec.keys.join(', ')}`,
    ).bind(userId).all<Row>()
    tables[table] = results
    total += results.length
  }
  if (total === 0) return null

  let budget = SCRIPTSHUB_BACKUP_ASSET_BUDGET
  const missingAssets: string[] = []
  const assets: Row[] = []
  for (const row of tables.scriptshub_assets) {
    const assetId = String(row.id)
    const size = Number(row.byte_size)
    const asset: Row = { ...row }
    const key = typeof row.r2_key === 'string' ? row.r2_key : ''
    delete asset.r2_key
    const object = size <= budget && env.FILES && key ? await env.FILES.get(key) : null
    if (!object) {
      missingAssets.push(assetId)
      assets.push(asset)
      continue
    }
    const bytes = new Uint8Array(await object.arrayBuffer())
    if (bytes.byteLength !== size || bytes.byteLength > budget) {
      missingAssets.push(assetId)
      assets.push(asset)
      continue
    }
    budget -= bytes.byteLength
    asset.data = bytesToBase64(bytes)
    assets.push(asset)
  }
  tables.scriptshub_assets = assets
  const document: ScriptsHubBackupDocument = {
    format: SCRIPTSHUB_BACKUP_FORMAT,
    version: SCRIPTSHUB_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    tables,
    missingAssets,
  }
  return JSON.stringify(document)
}

function parseDocument(source: unknown): ScriptsHubBackupDocument {
  let value = source
  if (typeof source === 'string') {
    try { value = JSON.parse(source) as unknown } catch { throw new Error('The ScriptsHub backup is not valid JSON') }
  }
  if (!record(value) || value.format !== SCRIPTSHUB_BACKUP_FORMAT || value.version !== SCRIPTSHUB_BACKUP_VERSION) {
    throw new Error('The ScriptsHub backup has an unsupported format')
  }
  if (!record(value.tables)) throw new Error('The ScriptsHub backup has no tables')
  const tables = {} as Record<TableName, Row[]>
  let total = 0
  for (const table of TABLES) {
    const raw = value.tables[table]
    if (!Array.isArray(raw) || raw.length > SPECS[table].max) {
      throw new Error(`The ScriptsHub backup has an invalid ${table} collection`)
    }
    if (raw.some((row) => !record(row))) throw new Error(`The ScriptsHub backup has an invalid ${table} row`)
    tables[table] = raw as Row[]
    total += raw.length
  }
  if (total > MAX_ROWS + MAX_FILES + MAX_REVISIONS + MAX_ASSETS) {
    throw new Error('The ScriptsHub backup contains too many rows')
  }
  if (!Array.isArray(value.missingAssets) || value.missingAssets.some((entry) => typeof entry !== 'string')) {
    throw new Error('The ScriptsHub backup has an invalid missing-assets list')
  }
  return {
    format: SCRIPTSHUB_BACKUP_FORMAT,
    version: SCRIPTSHUB_BACKUP_VERSION,
    exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt : '',
    tables,
    missingAssets: value.missingAssets as string[],
  }
}

function validateRows(document: ScriptsHubBackupDocument): Record<TableName, Row[]> {
  const tables = {} as Record<TableName, Row[]>
  for (const table of TABLES) tables[table] = []
  for (const raw of document.tables.scriptshub_folders) {
    tables.scriptshub_folders.push({
      id: id(raw.id), parent_id: optionalId(raw.parent_id, 'parent_id'), name: nonEmptyText(raw.name, 64, 'folder name'),
      position: integer(raw.position, 0, 1_000_000, 'folder position'), icon: optionalText(raw.icon, 32, 'folder icon'),
      color: color(raw.color), created_at: stamp(raw.created_at, 'created_at'), updated_at: stamp(raw.updated_at, 'updated_at'),
    })
  }
  for (const raw of document.tables.scriptshub_tags) {
    tables.scriptshub_tags.push({
      id: id(raw.id), name: nonEmptyText(raw.name, 64, 'tag name'), parent_id: optionalId(raw.parent_id, 'parent_id'),
      color: color(raw.color), created_at: stamp(raw.created_at, 'created_at'), updated_at: stamp(raw.updated_at, 'updated_at'),
    })
  }
  for (const raw of document.tables.scriptshub_snippets) {
    const sourceUrl = text(raw.source_url, 500, 'source_url')
    if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) throw new Error('The ScriptsHub backup has an invalid source_url')
    tables.scriptshub_snippets.push({
      id: id(raw.id), title: nonEmptyText(raw.title, 160, 'snippet title'), description: text(raw.description, 400, 'description'),
      folder_id: optionalId(raw.folder_id, 'folder_id'), language: text(raw.language, 32, 'language'),
      source_url: sourceUrl, notes: text(raw.notes, 2000, 'notes'),
      is_favorite: flag(raw.is_favorite, 'is_favorite'), is_pinned: flag(raw.is_pinned, 'is_pinned'),
      is_deprecated: flag(raw.is_deprecated, 'is_deprecated'),
      copy_count: integer(raw.copy_count, 0, Number.MAX_SAFE_INTEGER, 'copy_count'),
      download_count: integer(raw.download_count, 0, Number.MAX_SAFE_INTEGER, 'download_count'),
      rev: integer(raw.rev, 0, Number.MAX_SAFE_INTEGER, 'rev'),
      row_version: integer(raw.row_version, 0, Number.MAX_SAFE_INTEGER, 'row_version'),
      content_safe: flag(raw.content_safe, 'content_safe'), history_safe: flag(raw.history_safe, 'history_safe'),
      file_count: integer(raw.file_count, 0, 32, 'file_count'),
      char_count: integer(raw.char_count, 0, 16_000_000, 'char_count'), preview: text(raw.preview, 200, 'preview'),
      created_at: stamp(raw.created_at, 'created_at'), updated_at: stamp(raw.updated_at, 'updated_at'),
      last_used_at: optionalStamp(raw.last_used_at, 'last_used_at'),
      deleted_at: optionalStamp(raw.deleted_at, 'deleted_at'),
    })
  }
  for (const raw of document.tables.scriptshub_files) {
    tables.scriptshub_files.push({
      id: id(raw.id), snippet_id: id(raw.snippet_id, 'snippet_id'), name: nonEmptyText(raw.name, 128, 'file name'),
      language: text(raw.language, 32, 'language'), content: text(raw.content, 512_000, 'file content'),
      position: integer(raw.position, 0, 1_000_000, 'file position'), created_at: stamp(raw.created_at, 'created_at'),
      updated_at: stamp(raw.updated_at, 'updated_at'),
    })
  }
  for (const raw of document.tables.scriptshub_snippet_tags) {
    tables.scriptshub_snippet_tags.push({ snippet_id: id(raw.snippet_id, 'snippet_id'), tag_id: id(raw.tag_id, 'tag_id') })
  }
  for (const raw of document.tables.scriptshub_revisions) {
    const filesJson = text(raw.files_json, MAX_D1_VALUE_BYTES, 'revision files_json')
    let files: unknown
    try { files = JSON.parse(filesJson) } catch { throw new Error('The ScriptsHub backup has invalid revision files') }
    if (!Array.isArray(files) || files.length > 32 || files.some((file) => !record(file) || typeof file.content !== 'string')) {
      throw new Error('The ScriptsHub backup has invalid revision files')
    }
    const fileCount = files.length
    const charCount = files.reduce((total, file) => total + String(file.content).length, 0)
    if (!['create', 'save', 'restore', 'import', 'overwrite'].includes(String(raw.source))) {
      throw new Error('The ScriptsHub backup has an invalid revision source')
    }
    tables.scriptshub_revisions.push({
      snippet_id: id(raw.snippet_id, 'snippet_id'), version: integer(raw.version, 1, Number.MAX_SAFE_INTEGER, 'revision version'),
      title: text(raw.title, 160, 'revision title'), description: text(raw.description, 400, 'revision description'),
      files_json: filesJson, file_count: fileCount,
      char_count: charCount, diff_stat: text(raw.diff_stat, 100_000, 'diff_stat'),
      source: text(raw.source, 16, 'revision source'), is_protected: flag(raw.is_protected, 'is_protected'),
      created_at: stamp(raw.created_at, 'created_at'),
    })
  }
  for (const raw of document.tables.scriptshub_publications) {
    const path = text(raw.path, 200, 'publication path')
    if (publicationPathProblem(path)) throw new Error('The ScriptsHub backup has an invalid publication path')
    if (raw.visibility !== 'public' && raw.visibility !== 'token') throw new Error('The ScriptsHub backup has invalid publication visibility')
    tables.scriptshub_publications.push({
      id: id(raw.id), snippet_id: id(raw.snippet_id, 'snippet_id'), file_id: id(raw.file_id, 'file_id'), path,
      is_enabled: flag(raw.is_enabled, 'is_enabled'), visibility: raw.visibility,
      allow_versions: flag(raw.allow_versions, 'allow_versions'), expires_at: optionalStamp(raw.expires_at, 'expires_at'),
      created_at: stamp(raw.created_at, 'created_at'), updated_at: stamp(raw.updated_at, 'updated_at'),
      last_served_at: optionalStamp(raw.last_served_at, 'last_served_at'),
    })
  }
  const missing = new Set(document.missingAssets)
  if (missing.size !== document.missingAssets.length) throw new Error('The ScriptsHub backup has duplicate missing assets')
  let assetBytes = 0
  for (const raw of document.tables.scriptshub_assets) {
    const assetId = id(raw.id)
    const hasData = raw.data !== undefined
    if (hasData === missing.has(assetId)) throw new Error('The ScriptsHub backup has inconsistent missing asset metadata')
    const asset: Row = {
      id: assetId, snippet_id: id(raw.snippet_id, 'snippet_id'), file_name: nonEmptyText(raw.file_name, 128, 'asset filename'),
      content_type: text(raw.content_type, 255, 'asset content_type'),
      byte_size: integer(raw.byte_size, 0, ASSET_MAX_BYTES, 'asset byte_size'), created_at: stamp(raw.created_at, 'created_at'),
    }
    if (!/^(image\/(?!svg)[a-z0-9.+-]+|application\/(pdf|zip|octet-stream)|text\/plain|application\/json)$/i.test(String(asset.content_type))) {
      throw new Error('The ScriptsHub backup has an invalid asset content_type')
    }
    if (hasData) {
      if (typeof raw.data !== 'string' || raw.data.length > Math.ceil(ASSET_MAX_BYTES / 3) * 4) {
        throw new Error('The ScriptsHub backup has invalid asset data')
      }
      const bytes = base64ToBytes(raw.data)
      if (bytes.byteLength !== asset.byte_size) throw new Error('The ScriptsHub backup asset size does not match its bytes')
      assetBytes += bytes.byteLength
      if (assetBytes > SCRIPTSHUB_BACKUP_ASSET_BUDGET) throw new Error('The ScriptsHub backup exceeds the 40 MB asset budget')
      asset.data = raw.data
    }
    tables.scriptshub_assets.push(asset)
  }
  for (const assetId of missing) {
    if (!tables.scriptshub_assets.some((asset) => asset.id === assetId)) throw new Error('The ScriptsHub backup names an unknown missing asset')
  }

  for (const table of TABLES) {
    const spec = SPECS[table]
    const seen = new Set<string>()
    for (const row of tables[table]) {
      const key = spec.keys.map((column) => String(row[column])).join('\0')
      if (seen.has(key)) throw new Error(`The ScriptsHub backup has duplicate ${table} rows`)
      seen.add(key)
    }
  }
  validateReferences(tables)
  for (const snippet of tables.scriptshub_snippets) {
    const snippetId = String(snippet.id)
    const files = tables.scriptshub_files.filter((file) => String(file.snippet_id) === snippetId)
    const currentSafe = files.every((file) => !sensitiveScriptKinds(String(file.content)).length)
    const historySafe = tables.scriptshub_revisions
      .filter((revision) => String(revision.snippet_id) === snippetId)
      .every((revision) => {
        const files = JSON.parse(String(revision.files_json)) as Array<Record<string, unknown>>
        return files.every((file) => typeof file.content !== 'string' || !sensitiveScriptKinds(file.content).length)
      })
    snippet.content_safe = currentSafe ? 1 : 0
    snippet.history_safe = historySafe ? 1 : 0
    snippet.file_count = files.length
    snippet.char_count = files.reduce((total, file) => total + String(file.content).length, 0)
    snippet.preview = String([...files].sort((a, b) => Number(a.position) - Number(b.position))[0]?.content ?? '')
      .replace(/[\r\n]/g, ' ').slice(0, 200)
  }
  return tables
}

function validateReferences(tables: Record<TableName, Row[]>): void {
  const ids = (table: 'scriptshub_folders' | 'scriptshub_tags' | 'scriptshub_snippets') => new Set(tables[table].map((row) => String(row.id)))
  const folderIds = ids('scriptshub_folders')
  const tagIds = ids('scriptshub_tags')
  const snippetIds = ids('scriptshub_snippets')
  const filesById = new Map(tables.scriptshub_files.map((row) => [String(row.id), row]))
  for (const [table, parentIds] of [['scriptshub_folders', folderIds], ['scriptshub_tags', tagIds]] as const) {
    const parents = new Map(tables[table].map((row) => [String(row.id), row.parent_id == null ? null : String(row.parent_id)]))
    for (const [child, parent] of parents) {
      if (parent !== null && !parentIds.has(parent)) throw new Error(`The ScriptsHub backup has a dangling ${table} parent`)
      const visited = new Set<string>([child])
      let current = parent
      while (current !== null) {
        if (visited.has(current)) throw new Error('The ScriptsHub backup contains a cyclic hierarchy')
        visited.add(current)
        current = parents.get(current) ?? null
      }
    }
  }
  for (const snippet of tables.scriptshub_snippets) {
    const folderId = snippet.folder_id == null ? null : String(snippet.folder_id)
    if (folderId !== null && !folderIds.has(folderId)) throw new Error('The ScriptsHub backup has a dangling snippet folder')
  }
  const filesPerSnippet = new Map<string, number>()
  for (const file of tables.scriptshub_files) {
    const snippetId = String(file.snippet_id)
    if (!snippetIds.has(snippetId)) throw new Error('The ScriptsHub backup has a dangling file snippet')
    filesPerSnippet.set(snippetId, (filesPerSnippet.get(snippetId) ?? 0) + 1)
  }
  if ([...filesPerSnippet.values()].some((count) => count > 32)) throw new Error('The ScriptsHub backup has too many files for a snippet')
  for (const link of tables.scriptshub_snippet_tags) {
    if (!snippetIds.has(String(link.snippet_id)) || !tagIds.has(String(link.tag_id))) throw new Error('The ScriptsHub backup has a dangling tag link')
  }
  const revisionsPerSnippet = new Map<string, number>()
  for (const revision of tables.scriptshub_revisions) {
    const snippetId = String(revision.snippet_id)
    if (!snippetIds.has(snippetId)) throw new Error('The ScriptsHub backup has a dangling revision snippet')
    revisionsPerSnippet.set(snippetId, (revisionsPerSnippet.get(snippetId) ?? 0) + 1)
  }
  for (const publication of tables.scriptshub_publications) {
    const file = filesById.get(String(publication.file_id))
    if (!snippetIds.has(String(publication.snippet_id)) || !file || String(file.snippet_id) !== String(publication.snippet_id)) {
      throw new Error('The ScriptsHub backup has an invalid publication file')
    }
  }
  for (const asset of tables.scriptshub_assets) {
    if (!snippetIds.has(String(asset.snippet_id))) throw new Error('The ScriptsHub backup has a dangling asset snippet')
  }
}

/** Validate the whole document before staging, then replace all eight tables in one D1 batch. */
export async function applyBackupScriptsHub(env: Env, userId: string, source: unknown): Promise<ScriptsHubRestoreSummary> {
  const document = parseDocument(source)
  const tables = validateRows(document)
  const restoredAssets: Array<{ row: Row; key: string; bytes: Uint8Array }> = []
  if (env.FILES) {
    const existing = await env.DB.prepare('SELECT id, r2_key FROM scriptshub_assets WHERE user_id = ?1').bind(userId)
      .all<{ id: string; r2_key: string }>()
    for (const row of tables.scriptshub_assets) {
      if (typeof row.data !== 'string') continue
      if (!env.FILES) throw new Error('Asset storage is not configured')
      const bytes = base64ToBytes(row.data)
      let key = assetObjectKey(userId, String(row.id), String(row.content_type), String(row.file_name))
      const previous = existing.results.find((asset) => asset.id === row.id)
      if (previous?.r2_key === key) {
        const object = await env.FILES.get(key)
        if (object && await sha256Hex(new Uint8Array(await object.arrayBuffer())) === await sha256Hex(bytes)) {
          row.r2_key = key
          continue
        }
        // Never overwrite bytes the current rows still use before the final batch commits.
        key = key.replace(/(\.[^./]+)?$/, `-${(await sha256Hex(bytes)).slice(0, 16)}$1`)
      }
      row.r2_key = key
      restoredAssets.push({ row, key, bytes })
    }
  } else if (tables.scriptshub_assets.some((row) => typeof row.data === 'string')) {
    throw new Error('Asset storage is not configured')
  }

  const uploadedAssets: Array<{ key: string }> = []
  const rows = Object.fromEntries(TABLES.map((table) => [
    table,
    table === 'scriptshub_assets'
      ? tables[table].filter((row) => typeof row.data === 'string').length
      : tables[table].length,
  ])) as Record<TableName, number>
  try {
    for (const asset of restoredAssets) {
      if (!env.FILES) throw new Error('Asset storage is not configured')
      await env.FILES.put(asset.key, asset.bytes, {
        httpMetadata: { contentType: String(asset.row.content_type) },
      })
      uploadedAssets.push(asset)
    }
    await env.DB.prepare('DELETE FROM scriptshub_restore_stage WHERE user_id = ?1').bind(userId).run()
    const staged: D1PreparedStatement[] = []
    let position = 0
    for (const table of TABLES) {
      for (const row of tables[table]) {
        if (table === 'scriptshub_assets' && typeof row.data !== 'string') continue
        const restored = table === 'scriptshub_publications'
          ? { ...row, is_enabled: 0 }
          : row
        const json = JSON.stringify(restored)
        if (encoder.encode(json).byteLength > MAX_D1_VALUE_BYTES) throw new Error('A ScriptsHub restore row exceeds the D1 value limit')
        staged.push(env.DB.prepare(
          'INSERT INTO scriptshub_restore_stage (user_id, table_name, position, row_json) VALUES (?1, ?2, ?3, ?4)',
        ).bind(userId, table, position++, json))
        if (staged.length >= STAGE_BATCH_ROWS) {
          await env.DB.batch(staged.splice(0))
        }
      }
    }
    if (staged.length) await env.DB.batch(staged)

    const finalBatch: D1PreparedStatement[] = []
    for (const table of [...TABLES].reverse()) {
      finalBatch.push(env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?1`).bind(userId))
    }
    for (const table of TABLES) {
      const columns = table === 'scriptshub_assets'
        ? [...SPECS[table].columns, 'r2_key']
        : SPECS[table].columns
      const values = ['?1', ...columns.map((column) => `json_extract(row_json, '$.${column}')`)]
      finalBatch.push(env.DB.prepare(
        `INSERT INTO ${table} (user_id, ${columns.join(', ')})
         SELECT ${values.join(', ')} FROM scriptshub_restore_stage
         WHERE user_id = ?1 AND table_name = '${table}' ORDER BY position`,
      ).bind(userId))
    }
    await env.DB.batch(finalBatch)
  } catch (error) {
    await Promise.all(uploadedAssets.map(async (asset) => {
      try {
        await env.FILES?.delete(asset.key)
      } catch (cleanupError) {
        console.warn('[inkstone] scriptshub backup asset rollback failed:', cleanupError instanceof Error ? cleanupError.message : cleanupError)
      }
    }))
    throw error
  } finally {
    await env.DB.prepare('DELETE FROM scriptshub_restore_stage WHERE user_id = ?1').bind(userId).run()
  }
  return { rows, missingAssets: [...document.missingAssets] }
}
