/** Demo backend helpers for seed data, folders, backup, and import/export. */
import { APP_VERSION, LIMITS } from '@shared/constants'
import { utf8ByteLength } from '@shared/text-utils'
import { DEFAULT_INKNOTE_SETTINGS } from '@shared/inknote/constants'
import { organizerColorOrNull } from '@shared/organizer-colors'
import { deriveTitle, extractAttachmentIds } from '@shared/markdown-utils'
import type { BackupMode, BackupTarget, BackupTargetConfig, BackupTargetInput, ExportAttachment, ExportBundle, Folder, ImportResult, McpSettingsInfo, Note, NoteVersion, SessionInfo, ShareInfo } from '@shared/types'
import { createZip } from '@shared/zip'
import { listFolders, listTags, newDemoId, refreshNote, type DemoState } from './state'
export function inknoteDemoData() {
  const now = Date.now()
  const paper = { style: 'line' as const, color: 'white', spacing: 'normal' as const }
  const text = (id: string, y: number, value: string, size: number, bold = false) => ({
    id, x: 0.08, y, w: 0.84, h: 0.08, text: value, fontSize: size, color: '#1e293b',
    align: 'left' as const, bold, italic: false, underline: false, hl: null, lh: 1.3, list: null,
  })
  const stroke = (id: string, color: string, points: [number, number][]) => ({
    id, tool: 'pen' as const, style: 'normal' as const, shape: null, color, width: 3,
    points: points.map(([x, y]) => ({ x, y, p: 0.6 })),
  })
  const pages = [
    {
      id: 'demo-inknote-page-1', position: 0, rev: 1, updatedAt: now - 60_000,
      content: {
        format: 'inknote-page' as const, version: 1 as const,
        strokes: [
          stroke('demo-stroke-1', '#2563eb', [[120, 300], [180, 260], [240, 300], [300, 260], [360, 300], [420, 260], [480, 300]]),
          stroke('demo-stroke-2', '#dc2626', [[140, 420], [220, 380], [300, 420], [380, 380], [460, 420]]),
        ],
        texts: [
          text('demo-text-1', 0.1, 'Welcome to Inknote', 34, true),
          text('demo-text-2', 0.2, 'This page is drawn with real strokes — scroll, zoom and try the tools.', 18),
        ],
        images: [],
        bg: null,
      },
    },
    {
      id: 'demo-inknote-page-2', position: 1, rev: 1, updatedAt: now - 50_000,
      content: {
        format: 'inknote-page' as const, version: 1 as const,
        strokes: [stroke('demo-stroke-3', '#16a34a', [[160, 340], [260, 300], [360, 340], [460, 300], [560, 340]])],
        texts: [text('demo-text-3', 0.1, 'The second page', 30, true)],
        images: [],
        bg: null,
      },
    },
  ]
  const note = {
    id: 'demo-inknote-note-1',
    notebookId: 'demo-inknote-notebook-1',
    title: 'Sample handwritten note',
    pageCount: pages.length,
    contentBytes: pages.reduce((sum, page) => sum + utf8ByteLength(JSON.stringify(page.content)), 0),
    pageWidth: 816,
    pageHeight: 1056,
    contentWidth: 816,
    contentHeight: 1056,
    paper,
    colorTag: null,
    pinned: false,
    coverAssetId: null,
    coverUrl: null,
    rev: 1,
    createdAt: now - 3_600_000,
    updatedAt: now - 50_000,
    deletedAt: null,
  }
  return {
    subjects: [{ id: 'demo-inknote-subject-1', name: 'Sample project', position: 0 }],
    notebooks: [{ id: 'demo-inknote-notebook-1', subjectId: 'demo-inknote-subject-1', name: 'Sample notebook', coverColor: '#38bdf8', emoji: '', position: 0 }],
    notes: [{ note, pages }],
    settings: { ...DEFAULT_INKNOTE_SETTINGS, openTabs: [note.id], welcomeSeen: true },
  }
}

export function demoMcpSettings(now = Date.now()): McpSettingsInfo {
  return {
    enabled: true,
    canManageGlobal: true,
    endpoint: 'https://your-inkstone.example/mcp',
    oauth: true,
    preferences: {
      writeEnabled: true,
      trashEnabled: false,
      disabledTools: [],
      updatedAt: now - 24 * 60 * 60 * 1000,
    },
    // A short list rather than the server's real forty: the demo is a picture of the screen, and the
    // switches it draws are the same ones the real catalog drives.
    tools: [
      { name: 'search', title: 'Search Inkstone', description: 'Search private notes by keyword and meaning.' },
      { name: 'fetch', title: 'Fetch Inkstone note', description: 'Fetch one private note by id.' },
      { name: 'create_note', title: 'Create note', description: 'Create a note from Markdown.' },
    ],
    apiKeys: [{
      id: 'demo-api-key',
      name: 'Automation key',
      scopes: ['notes:read', 'notes:write'],
      createdAt: now - 14 * 24 * 60 * 60 * 1000,
      lastUsedAt: now - 18 * 60 * 1000,
    }],
    aiSearch: {
      available: true,
      enabled: true,
      model: '@cf/baai/bge-m3',
      indexedCount: 24,
      pendingCount: 2,
      reason: null,
    },
    grants: [{
      id: 'demo-grant',
      clientId: 'demo-desktop-client',
      clientName: 'Desktop MCP client',
      clientUri: 'https://example.com',
      scopes: ['notes:read', 'notes:write'],
      createdAt: now - 7 * 24 * 60 * 60 * 1000,
      expiresAt: null,
    }],
    privacy: {
      publicEndpoint: false,
      perUserIndex: true,
      externalClientReceivesSelectedContent: true,
    },
  }
}

export function siteInfo(state: DemoState) {
  return {
    name: 'Inkstone Demo',
    initialized: true,
    registrationOpen: state.registrationOpen,
    r2Enabled: false,
    kvEnabled: false,
    attachmentStorage: null,
    realtimeEnabled: false,
    version: APP_VERSION,
  } as const
}

export function sessionInfo(state: DemoState): SessionInfo {
  return {
    user: state.authenticated ? state.user : null,
    site: siteInfo(state),
    settings: state.authenticated ? state.settings : null,
  }
}

export async function jsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await request.json()
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

export function apiError(status: number, code: string, message: string, details?: unknown): Response {
  return new Response(
    JSON.stringify({ error: { code, message, ...(details === undefined ? {} : { details }) } }),
    { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } },
  )
}

export function saveVersion(state: DemoState, note: Note): void {
  const version: NoteVersion = {
    id: newDemoId(),
    noteId: note.id,
    title: note.title,
    size: new TextEncoder().encode(note.content).byteLength,
    createdAt: Date.now(),
    content: note.content,
  }
  state.versions.set(note.id, [version, ...(state.versions.get(note.id) ?? [])].slice(0, 50))
}

export function findVersion(state: DemoState, noteId: string, versionId: string): NoteVersion | null {
  return state.versions.get(noteId)?.find((version) => version.id === versionId) ?? null
}

export function purgeNote(state: DemoState, id: string): void {
  state.notes.delete(id)
  state.versions.delete(id)
  state.shares.delete(id)
  state.cursor++
}

export function demoFolderSiblings(
  state: DemoState,
  parentId: string | null,
  excludeId?: string,
): Folder[] {
  return [...state.folders.values()]
    .filter((folder) => folder.parentId === parentId && folder.id !== excludeId)
    .sort((left, right) => left.position - right.position || left.createdAt - right.createdAt || left.id.localeCompare(right.id))
}

export function availableDemoFolderName(siblings: Folder[], base: string): string {
  const names = new Set(siblings.map((folder) => folder.name.toLocaleLowerCase()))
  if (!names.has(base.toLocaleLowerCase())) return base
  let suffix = 2
  while (names.has(`${base} ${suffix}`.toLocaleLowerCase())) suffix++
  return `${base} ${suffix}`
}

export function demoFolderDepth(state: DemoState, id: string): number {
  let depth = 1
  let cursor = state.folders.get(id)?.parentId ?? null
  const visited = new Set([id])
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    depth++
    cursor = state.folders.get(cursor)?.parentId ?? null
  }
  return depth
}

export function demoFolderHeight(state: DemoState, rootId: string): number {
  let height = 1
  const queue: Array<[string, number]> = [[rootId, 1]]
  const visited = new Set<string>()
  while (queue.length) {
    const [id, depth] = queue.shift()!
    if (visited.has(id)) continue
    visited.add(id)
    height = Math.max(height, depth)
    for (const folder of state.folders.values()) {
      if (folder.parentId === id) queue.push([folder.id, depth + 1])
    }
  }
  return height
}

export function promoteDemoFolderChildren(state: DemoState, root: Folder): void {
  const siblings = demoFolderSiblings(state, root.parentId)
  const children = demoFolderSiblings(state, root.id)
  const index = siblings.findIndex((folder) => folder.id === root.id)
  if (index < 0) return
  siblings.splice(index, 1, ...children)
  const now = Date.now()
  siblings.forEach((folder, orderIndex) => {
    state.folders.set(folder.id, {
      ...folder,
      parentId: folder.parentId === root.id ? root.parentId : folder.parentId,
      position: (orderIndex + 1) * 1000,
      updatedAt: folder.parentId === root.id ? now : folder.updatedAt,
    })
  })
}

export function folderDescendants(state: DemoState, rootId: string): Set<string> {
  const ids = new Set([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const folder of state.folders.values()) {
      if (folder.parentId && ids.has(folder.parentId) && !ids.has(folder.id)) {
        ids.add(folder.id)
        changed = true
      }
    }
  }
  return ids
}

export function attachmentReferenceCounts(state: DemoState): Map<string, number> {
  const references = new Map<string, number>()
  for (const note of state.notes.values()) {
    for (const id of extractAttachmentIds(note.content)) {
      if (!state.attachments.has(id)) continue
      references.set(id, (references.get(id) ?? 0) + 1)
    }
    for (const attachment of state.attachments.values()) {
      if (!note.content.includes(attachment.meta.url)) continue
      references.set(attachment.meta.id, (references.get(attachment.meta.id) ?? 0) + 1)
    }
  }
  return references
}

export async function browserFileUrl(file: File): Promise<string> {
  if (typeof URL.createObjectURL === 'function') return URL.createObjectURL(file)
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:${file.type || 'application/octet-stream'};base64,${btoa(binary)}`
}

export function revokeAttachment(url: string): void {
  if (url.startsWith('blob:') && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
}

export function absoluteShare(info: ShareInfo, requestUrl: string): ShareInfo {
  return { ...info, url: `${new URL(requestUrl).origin}/s/${info.slug}` }
}

export function createBackupTarget(input: BackupTargetInput): BackupTarget {
  const now = Date.now()
  const type = input.type
  const config = demoBackupConfig(input)
  return {
    id: newDemoId(),
    type,
    name: input.name.trim(),
    enabled: input.enabled ?? true,
    config,
    hasSecret: hasDemoBackupSecret(type, input.secret),
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    createdAt: now,
    updatedAt: now,
  }
}

export function demoBackupConfig(input: BackupTargetInput): BackupTargetConfig {
  const mode: BackupMode = input.config.mode === 'mirror' ? 'mirror' : 'archive'
  return input.type === 's3'
    ? {
        endpoint: input.config.endpoint ?? '',
        region: input.config.region ?? 'auto',
        bucket: input.config.bucket ?? '',
        prefix: input.config.prefix ?? '',
        pathStyle: input.config.pathStyle ?? true,
        mode,
      }
    : {
        url: input.config.url ?? '',
        username: input.config.username ?? '',
        prefix: input.config.prefix ?? '',
        mode,
      }
}

export function demoBackupTargetError(input: BackupTargetInput, requireSecret: boolean): string | null {
  if (input.type !== 's3' && input.type !== 'webdav') return 'type must be s3 or webdav'
  if (typeof input.name !== 'string' || !input.name.trim()) return 'Enter a name'
  if (input.name.trim().length > 120) return 'The name must not exceed 120 characters'
  if (!input.config || typeof input.config !== 'object' || Array.isArray(input.config)) {
    return 'config must be an object'
  }
  if (input.type === 's3') {
    if (typeof input.config.bucket !== 'string' || !input.config.bucket.trim()) {
      return 'Enter a bucket name'
    }
    if (requireSecret && !hasDemoBackupSecret('s3', input.secret)) {
      return 'Enter an Access Key and Secret Key'
    }
    return null
  }
  if (typeof input.config.url !== 'string' || !input.config.url.trim()) return 'Enter a WebDAV URL'
  if (typeof input.config.username !== 'string' || !input.config.username.trim()) return 'Enter a username'
  if (requireSecret && !hasDemoBackupSecret('webdav', input.secret)) return 'Enter a password'
  return null
}

export function hasDemoBackupSecret(
  type: BackupTargetInput['type'],
  secret: BackupTargetInput['secret'],
): boolean {
  if (type === 's3') {
    return Boolean(secret?.accessKeyId?.trim() && secret.secretAccessKey?.trim())
  }
  return Boolean(secret?.password?.trim())
}

export function exportBundle(state: DemoState): ExportBundle {
  return {
    format: 'inkstone-export',
    version: 1,
    exportedAt: Date.now(),
    user: { login: state.user.login, name: state.user.name },
    folders: listFolders(state),
    tags: listTags(state),
    notes: [...state.notes.values()],
    attachments: [],
  }
}

export async function exportResponse(state: DemoState, format: 'json' | 'zip'): Promise<Response> {
  const baseBundle = exportBundle(state)
  const encoder = new TextEncoder()
  if (format === 'json') {
    return new Response(JSON.stringify(baseBundle, null, 2), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="inkstone-demo.json"',
      },
    })
  }
  const storedAttachments = [...state.attachments.values()]
  const notes = [...state.notes.values()].map((note) => ({
    ...note,
    content: storedAttachments.reduce(
      (content, attachment) => content.replaceAll(attachment.meta.url, `/api/files/${attachment.meta.id}`),
      note.content,
    ),
  }))
  const noteEntries = demoNoteEntries(notes, encoder)
  const expandedBytes = noteEntries.reduce((total, entry) => total + entry.data.byteLength, 0)
    + storedAttachments.reduce((total, attachment) => total + attachment.meta.size, 0)
  if (expandedBytes > LIMITS.importArchiveExpandedMaxBytes) {
    return apiError(413, 'payload_too_large', 'The demo ZIP would exceed the 80 MB expanded archive limit')
  }
  if (noteEntries.length + storedAttachments.length + 1 > LIMITS.importArchiveEntriesMax) {
    return apiError(413, 'payload_too_large', 'The demo ZIP would contain too many files')
  }

  const attachments: ExportAttachment[] = []
  const attachmentEntries: Array<{ path: string, data: Uint8Array }> = []
  for (const attachment of storedAttachments) {
    const data = new Uint8Array(await attachment.file.arrayBuffer())
    const filename = safeAttachmentFilename(attachment.meta.filename)
    const path = `attachments/${attachment.meta.id}/${filename}`
    attachments.push({
      id: attachment.meta.id,
      noteId: attachment.meta.noteId,
      filename,
      mime: attachment.meta.mime,
      size: data.byteLength,
      width: attachment.meta.width,
      height: attachment.meta.height,
      createdAt: attachment.meta.createdAt,
      path,
      sha256: await sha256Hex(data),
    })
    attachmentEntries.push({ path, data })
  }
  const bundle: ExportBundle = { ...baseBundle, notes, attachments }
  const entries = [
    { path: 'inkstone-export.json', data: encoder.encode(JSON.stringify(bundle, null, 2)) },
    ...noteEntries,
    ...attachmentEntries,
  ]
  if (entries.reduce((total, entry) => total + entry.data.byteLength, 0) > LIMITS.importArchiveExpandedMaxBytes) {
    return apiError(413, 'payload_too_large', 'The demo ZIP would exceed the 80 MB expanded archive limit')
  }
  const data = createZip(entries)
  return new Response(data as BodyInit, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="inkstone-demo.zip"',
    },
  })
}

export function demoNoteEntries(notes: Iterable<Note>, encoder: TextEncoder): Array<{ path: string, data: Uint8Array }> {
  const used = new Set<string>()
  return [...notes].map((note) => {
    const base = safeFilename(note.title)
    let name = base
    let suffix = 2
    while (used.has(name.toLocaleLowerCase())) name = `${base} (${suffix++})`
    used.add(name.toLocaleLowerCase())
    return { path: `notes/${name}.md`, data: encoder.encode(note.content) }
  })
}

export function safeFilename(value: string): string {
  return (value || 'Untitled note').replace(/[\\/:*?"<>|]/g, '-').slice(0, 100)
}

export function safeAttachmentFilename(value: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/^\.+/, '')
    .trim()
  return (cleaned || 'file').slice(0, 180)
}

export async function importBundle(
  state: DemoState,
  value: unknown,
  result: ImportResult,
  archiveEntries?: Map<string, Uint8Array>,
): Promise<void> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid export file')
  const bundle = value as Partial<ExportBundle>
  if (!Array.isArray(bundle.notes)) throw new Error('The export contains no notes')
  const importedAttachments = archiveEntries
    ? await importBundleAttachments(state, Array.isArray(bundle.attachments) ? bundle.attachments : [], archiveEntries, result)
    : { urls: new Map<string, string>(), sourceNotes: new Map<string, string | null>() }
  if (!archiveEntries && Array.isArray(bundle.attachments) && bundle.attachments.length > 0) {
    result.skippedAttachments += bundle.attachments.length
    result.warnings.push('Attachment bytes are unavailable in JSON exports')
  }
  const folderMap = new Map<string, string>()
  for (const raw of Array.isArray(bundle.folders) ? bundle.folders : []) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') continue
    const id = state.folders.has(raw.id) ? newDemoId() : raw.id
    folderMap.set(raw.id, id)
    state.folders.set(id, {
      id,
      parentId: raw.parentId ? folderMap.get(raw.parentId) ?? null : null,
      name: typeof raw.name === 'string' ? raw.name : 'Imported folder',
      icon: typeof raw.icon === 'string' ? raw.icon : null,
      color: organizerColorOrNull(raw.color),
      position: Number.isFinite(raw.position) ? raw.position : state.folders.size + 1,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
      updatedAt: Date.now(),
    })
    result.createdFolders++
  }
  const noteMap = new Map<string, string>()
  for (const raw of bundle.notes) {
    if (!raw || typeof raw !== 'object' || typeof raw.content !== 'string') {
      result.skippedNotes++
      continue
    }
    const folderId = typeof raw.folderId === 'string' ? folderMap.get(raw.folderId) ?? null : null
    let content = raw.content
    for (const sourceId of extractAttachmentIds(content)) {
      const url = importedAttachments.urls.get(sourceId)
      if (url) content = content.replaceAll(`/api/files/${sourceId}`, url)
    }
    const id = createImportedNote(state, content, typeof raw.title === 'string' ? raw.title : undefined, folderId)
    if (typeof raw.id === 'string') noteMap.set(raw.id, id)
    result.createdNotes++
  }
  for (const [id, sourceNoteId] of importedAttachments.sourceNotes) {
    const attachment = state.attachments.get(id)
    if (!attachment) continue
    attachment.meta = { ...attachment.meta, noteId: sourceNoteId ? noteMap.get(sourceNoteId) ?? null : null }
  }
}

export function createImportedNote(
  state: DemoState,
  content: string,
  title: string | undefined,
  folderId: string | null,
): string {
  const now = Date.now()
  const id = newDemoId()
  const note = refreshNote({
    id,
    title: title ?? deriveTitle(content),
    excerpt: '',
    content: '',
    isEncrypted: false,
    folderId,
    tags: [],
    isPinned: false,
    isStarred: false,
    isArchived: false,
    wordCount: 0,
    charCount: 0,
    rev: 1,
    position: now,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }, content, title)
  state.notes.set(id, note)
  return id
}

export async function importBundleAttachments(
  state: DemoState,
  rawAttachments: ExportAttachment[],
  archiveEntries: Map<string, Uint8Array>,
  result: ImportResult,
): Promise<{ urls: Map<string, string>, sourceNotes: Map<string, string | null> }> {
  const prepared: Array<{
    sourceId: string
    sourceNoteId: string | null
    id: string
    filename: string
    mime: string
    width: number | null
    height: number | null
    createdAt: number
    data: Uint8Array
  }> = []
  let importedBytes = 0
  const sourceIds = new Set<string>()
  const manifestPaths = new Set<string>()
  for (const raw of rawAttachments) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^[0-9a-hjkmnp-tv-z]{26}$/.test(raw.id)) {
      throw new Error('The export contains an invalid attachment ID')
    }
    if (sourceIds.has(raw.id)) throw new Error(`The export contains a duplicate attachment ID: ${raw.id}`)
    sourceIds.add(raw.id)
    if (typeof raw.path !== 'string' || !raw.path || typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(raw.sha256)) {
      throw new Error(`The export contains invalid attachment metadata: ${raw.id}`)
    }
    const pathSegments = raw.path.split('/')
    if (
      raw.path.length > 512 ||
      raw.path.includes('\\') ||
      pathSegments.length !== 3 ||
      pathSegments[0] !== 'attachments' ||
      pathSegments[1] !== raw.id ||
      !pathSegments[2] ||
      /[\u0000-\u001f]/.test(pathSegments[2])
    ) throw new Error(`The export contains an invalid attachment path: ${raw.id}`)
    const pathKey = raw.path.toLocaleLowerCase()
    if (manifestPaths.has(pathKey)) throw new Error(`The export contains a duplicate attachment path: ${raw.path}`)
    manifestPaths.add(pathKey)
    const filename = typeof raw.filename === 'string' ? raw.filename : ''
    const mime = typeof raw.mime === 'string' ? raw.mime : ''
    if (!filename || filename.length > 180 || !mime || mime.length > 255) {
      throw new Error(`The export contains invalid attachment metadata: ${raw.id}`)
    }
    const data = archiveEntries.get(pathKey)
    if (!data) {
      result.skippedAttachments++
      result.warnings.push(`${filename}: attachment bytes are missing from the backup and were not restored`)
      continue
    }
    if (!Number.isSafeInteger(raw.size) || raw.size !== data.byteLength || data.byteLength > LIMITS.attachmentMaxBytes) {
      throw new Error(`The ZIP attachment has an invalid size: ${raw.filename || raw.id}`)
    }
    if (await sha256Hex(data) !== raw.sha256.toLocaleLowerCase()) {
      throw new Error(`The ZIP attachment checksum failed: ${raw.filename || raw.id}`)
    }
    importedBytes += data.byteLength
    prepared.push({
      sourceId: raw.id,
      sourceNoteId: typeof raw.noteId === 'string' && /^[0-9a-hjkmnp-tv-z]{26}$/.test(raw.noteId) ? raw.noteId : null,
      id: state.attachments.has(raw.id) ? newDemoId() : raw.id,
      filename,
      mime,
      width: Number.isFinite(raw.width) ? raw.width : null,
      height: Number.isFinite(raw.height) ? raw.height : null,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
      data,
    })
  }
  const usedBytes = [...state.attachments.values()].reduce((total, attachment) => total + attachment.meta.size, 0)
  if (usedBytes + importedBytes > LIMITS.attachmentQuotaBytes) {
    throw new Error('The imported attachments would exceed the account quota')
  }

  const imported = new Map<string, string>()
  const sourceNotes = new Map<string, string | null>()
  const createdIds: string[] = []
  try {
    for (const item of prepared) {
      const file = new File([item.data.slice().buffer as ArrayBuffer], item.filename, {
        type: item.mime,
        lastModified: item.createdAt,
      })
      const url = await browserFileUrl(file)
      state.attachments.set(item.id, {
        file,
        meta: {
          id: item.id,
          noteId: null,
          filename: item.filename,
          mime: item.mime,
          size: file.size,
          width: item.width,
          height: item.height,
          url,
          createdAt: item.createdAt,
        },
      })
      createdIds.push(item.id)
      imported.set(item.sourceId, url)
      sourceNotes.set(item.id, item.sourceNoteId)
      result.createdAttachments++
    }
  } catch (error) {
    for (const id of createdIds) {
      const attachment = state.attachments.get(id)
      if (attachment) revokeAttachment(attachment.meta.url)
      state.attachments.delete(id)
      sourceNotes.delete(id)
      result.createdAttachments--
    }
    throw error
  }
  return { urls: imported, sourceNotes }
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return [...digest].map((value) => value.toString(16).padStart(2, '0')).join('')
}
