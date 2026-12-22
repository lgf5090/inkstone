import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import {
  IMGBED_LINK_FORMATS,
  isKnownImgbedChannel,
  isKnownImgbedMimeType,
  channelPublicUrlFor,
  fileBaseUrl,
  fileIdentity,
  linkContentsFor,
  linkFor,
  normalizeImgbedTagColor,
  normalizeTag,
  normalizeTags,
  parseSearchQuery,
  sanitizeFileName,
  sanitizeFolderPath,
  type ImgbedFile,
  type ImgbedLinkFormat,
  type ImgbedListQuery,
  type ImgbedPart,
  type ImgbedTagColor,
} from '@shared/imgbed/model'
import { parseSettingsGroup, type ImgbedOthersSettings, type ImgbedSecuritySettings } from '@shared/imgbed/settings'
import { imgbedFileScope, requireImgbedActor, type ImgbedActor, type ImgbedContext } from './auth'
import { invalidateChannelUsage, listResolvedChannels, publicChannel, resolveFileChannel } from './channels'
import {
  addFileTags,
  addLibraryStatuses,
  allDirectories,
  getSidebarData,
  setFileFlags,
  autocompleteTags,
  fileExists,
  filesByIp,
  getFile,
  getFilesByIds,
  getFileTags,
  getSettingsGroup,
  getStats,
  getChannelUsage,
  insertFile,
  listFiles,
  listFilesForBackup,
  renameFileRow,
  replaceFileTags,
  restoreFileState,
  restoreTrashFiles,
  saveSettingsGroup,
  softDeleteFiles,
  customerRows,
  tagsByFile,
} from './store'
import { blockedIps, blockIp, isIpBlockedByEntries, scopeAllows, unblockIp } from './tokens'
import { clientPublicFileUrl, getWholeFile, moveWholeFile, StorageError } from './storage'
import { purgeFiles } from './trash'
import { readBackupExtras, restoreBackupExtras, type ImgbedBackupExtras } from './backup'
import { deleteTagColor, listAllTagColors, listTagColors, upsertTagColor } from './tags'
import { assertExternalHttpUrl } from './url-guard'
import { IMGBED_RESTORE_JSON_MAX_BYTES, readUploadJson } from './upload-guard'
import { imgbedNoStoreMiddleware } from './response-headers'
import { invalidateImgbedCorsSecurity } from './cors-settings'

export function actorCanManage(actor: ImgbedActor | null): boolean {
  if (!actor) return false
  return actor.kind === 'session' ? actor.role === 'owner' : scopeAllows(actor.scopes, 'manage')
}

export function redactImgbedFile(file: ImgbedFile, privileged: boolean): ImgbedFile {
  if (privileged) return file
  return { ...file, objectKey: '', uploadIp: null, uploadAddress: null, externalLink: null, parts: null }
}

export const imgbedManageRoutes = new Hono<AppBindings>()

imgbedManageRoutes.use('*', imgbedNoStoreMiddleware)

function queryList(c: { req: { url: string } }): ImgbedListQuery {
  const url = new URL(c.req.url)
  const list = (key: string) => (url.searchParams.get(key) ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  const search = parseSearchQuery(url.searchParams.get('search') ?? '')
  return {
    dir: url.searchParams.get('dir') ?? '',
    start: Number(url.searchParams.get('start') ?? 0),
    count: url.searchParams.get('count') === null ? 50 : Number(url.searchParams.get('count')),
    search: search.keywords,
    includeTags: [...list('includeTags'), ...search.includeTags],
    excludeTags: [...list('excludeTags'), ...search.excludeTags],
    listType: list('listType'),
    accessStatus: list('accessStatus'),
    label: list('label'),
    fileType: list('fileType'),
    channel: list('channel'),
    channelName: list('channelName'),
    favorite: url.searchParams.get('favorite') === 'true',
    pinned: url.searchParams.get('pinned') === 'true',
    galleryPublishedOnly: url.searchParams.get('galleryPublishedOnly') === 'true',
    shared: url.searchParams.get('shared') === 'true',
    published: url.searchParams.has('published') ? url.searchParams.get('published') === 'true' : undefined,
    untagged: url.searchParams.get('untagged') === 'true',
    duplicate: url.searchParams.get('duplicate') === 'true',
    minSizeBytes: url.searchParams.has('minSizeBytes') ? Number(url.searchParams.get('minSizeBytes')) : undefined,
    albumId: url.searchParams.get('albumId') ?? undefined,
    tagPrefix: url.searchParams.get('tagPrefix') ?? '',
    createdFrom: url.searchParams.get('createdFrom') ? Number(url.searchParams.get('createdFrom')) : undefined,
    createdTo: url.searchParams.get('createdTo') ? Number(url.searchParams.get('createdTo')) : undefined,
    recursive: url.searchParams.get('recursive') === 'true',
    skipDirectories: url.searchParams.get('skipDirectories') === 'true',
    sort: (url.searchParams.get('sort') ?? 'time') as ImgbedListQuery['sort'],
    sortOrder: (url.searchParams.get('sortOrder') ?? 'desc') as ImgbedListQuery['sortOrder'],
    afterCreatedAt: url.searchParams.has('afterCreatedAt') ? Number(url.searchParams.get('afterCreatedAt')) : undefined,
    afterId: url.searchParams.get('afterId') ?? undefined,
    afterPinned: url.searchParams.has('afterPinned') ? url.searchParams.get('afterPinned') === 'true' : undefined,
  }
}

function fileForBackup(file: ImgbedFile) {
  return {
    id: file.id, objectKey: file.objectKey, thumbnailKey: file.thumbnailKey, fileName: file.fileName, fileType: file.fileType,
    category: file.category, sizeBytes: file.sizeBytes, sha256: file.sha256, width: file.width, height: file.height,
    uploadIp: file.uploadIp, uploadAddress: file.uploadAddress, listType: file.listType,
    label: file.label, directory: file.directory, source: file.source, externalLink: file.externalLink,
    channel: file.channel, channelName: file.channelName, channelId: file.channelId, isChunked: file.isChunked,
    parts: file.parts, uploaderId: file.uploaderId, galleryPublished: file.galleryPublished, createdAt: file.createdAt,
    updatedAt: file.updatedAt, favorite: file.favorite, pinned: file.pinned, deletedAt: file.deletedAt,
    viewCount: file.viewCount, bandwidthBytes: file.bandwidthBytes, tags: file.tags,
  }
}

interface DirectoryNode { name: string; path: string; children: DirectoryNode[] }

function directoryTree(directories: string[]): DirectoryNode {
  const root: DirectoryNode = { name: '/', path: '', children: [] }
  const nodes = new Map<string, DirectoryNode>([['', root]])
  for (const directory of directories.toSorted()) {
    const parts = directory.split('/').filter(Boolean)
    let parent = root
    let path = ''
    for (const part of parts) {
      path += `${part}/`
      let node = nodes.get(path)
      if (!node) {
        node = { name: part, path, children: [] }
        nodes.set(path, node)
        parent.children.push(node)
      }
      parent = node
    }
  }
  return root
}

imgbedManageRoutes.get('/manage/list', async (c) => {
  const actor = await requireImgbedActor(c, 'list')
  const result = await listFiles(c.env.DB, queryList(c), imgbedFileScope(actor))
  const privileged = actorCanManage(actor)
  const enriched = await addLibraryStatuses(c.env.DB, result.files)
  return c.json({
    ...result,
    ...enriched,
    files: enriched.files.map((file) => redactImgbedFile(file, privileged)),
  })
})

imgbedManageRoutes.get('/manage/sidebar', async (c) => {
  const actor = await requireImgbedActor(c, 'list')
  const url = new URL(c.req.url)
  return c.json(await getSidebarData(c.env.DB, {
    timezoneOffset: Number(url.searchParams.get('tz') ?? 0),
    days: Number(url.searchParams.get('days') ?? 90),
  }, imgbedFileScope(actor)))
})

imgbedManageRoutes.post('/manage/files/flags', async (c) => {
  const actor = await requireImgbedActor(c, 'upload')
  const body = await c.req.json().catch(() => null) as { ids?: string[]; favorite?: boolean; pinned?: boolean } | null
  const ids = Array.isArray(body?.ids) ? body!.ids.filter((id) => typeof id === 'string').slice(0, 1000) : []
  if (!ids.length) throw ApiError.badRequest('ids are required')
  const flags = { ...(typeof body?.favorite === 'boolean' ? { favorite: body.favorite } : {}), ...(typeof body?.pinned === 'boolean' ? { pinned: body.pinned } : {}) }
  if (!Object.keys(flags).length) throw ApiError.badRequest('favorite or pinned is required')
  const result = await setFileFlags(c.env.DB, ids, flags, imgbedFileScope(actor))
  return c.json({ ok: result.updated === ids.length, ...result }, result.updated === ids.length ? 200 : 207)
})

imgbedManageRoutes.get('/manage/stats', async (c) => {
  const actor = await requireImgbedActor(c, 'manage')
  const url = new URL(c.req.url)
  return c.json(await getStats(c.env.DB, {
    timezoneOffset: Number(url.searchParams.get('timezoneOffset') ?? 0),
    startDate: url.searchParams.get('trendStartDate') ?? undefined,
    endDate: url.searchParams.get('trendEndDate') ?? undefined,
    maxPoints: Number(url.searchParams.get('trendMaxPoints') ?? 90),
    seriesLimit: Number(url.searchParams.get('trendSeriesLimit') ?? 8),
  }, imgbedFileScope(actor)))
})

imgbedManageRoutes.get('/manage/quota', async (c) => {
  await requireImgbedActor(c, 'manage')
  const channels = await listResolvedChannels(c.env, c.env.DB, true)
  const usage = await getChannelUsage(c.env.DB)
  return c.json({ channels: channels.map((channel) => publicChannel(channel)), usage })
})

imgbedManageRoutes.get('/manage/files/links', async (c) => {
  const actor = await requireImgbedActor(c, 'list')
  const id = new URL(c.req.url).searchParams.get('id') ?? ''
  const file = await getFile(c.env.DB, id, false, imgbedFileScope(actor))
  if (!file) throw ApiError.notFound('File not found')
  if (!actorCanManage(actor)) return c.json({ links: [{ kind: 'originUrl', value: `/imgbed/file/${file.id}` }] })
  const channel = await resolveFileChannel(c.env, c.env.DB, file)
  const directUrl = channel ? clientPublicFileUrl(channel, file.objectKey || file.id, file.fileType, file.fileName) : ''
  const links = linkContentsFor(file.channel).map((kind) => {
    if (kind === 'tgId') return { kind, value: file.objectKey }
    if (kind === 's3Location') return { kind, value: file.objectKey }
    if (kind === 's3CdnFileUrl' || kind === 'webdavPublicUrl') return { kind, value: directUrl }
    return { kind, value: `/imgbed/file/${file.id}` }
  }).filter((item) => item.value)
  return c.json({ links })
})

imgbedManageRoutes.get('/manage/files', async (c) => {
  const actor = await requireImgbedActor(c, 'list')
  const id = new URL(c.req.url).searchParams.get('id') ?? ''
  const file = await getFile(c.env.DB, id, false, imgbedFileScope(actor))
  if (!file) throw ApiError.notFound('File not found')
  return c.json(redactImgbedFile(file, actorCanManage(actor)))
})

imgbedManageRoutes.patch('/manage/files', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { id?: string; fileName?: string; fileType?: string } | null
  if (!body?.id) throw ApiError.badRequest('id is required')
  const file = await getFile(c.env.DB, body.id, false, imgbedFileScope(actor))
  if (!file) throw ApiError.notFound('File not found')
  const fileName = typeof body.fileName === 'string' ? sanitizeFileName(body.fileName) : undefined
  const fileType = typeof body.fileType === 'string' && body.fileType.length <= 255 ? body.fileType : undefined
  await c.env.DB.prepare(
    `UPDATE imgbed_files SET
       file_name = COALESCE(?2, file_name),
       file_type = COALESCE(?3, file_type),
       updated_at = ?4
     WHERE id = ?1`,
  ).bind(body.id, fileName ?? null, fileType ?? null, Date.now()).run()
  const updated = await getFile(c.env.DB, body.id, false, imgbedFileScope(actor))
  return c.json(updated ? redactImgbedFile(updated, actorCanManage(actor)) : null)
})

imgbedManageRoutes.post('/manage/files/access', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { ids?: string[]; listType?: string; label?: string } | null
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string').slice(0, 1000) : []
  if (!ids.length) throw ApiError.badRequest('ids are required')
  const listType = ['None', 'White', 'Block'].includes(body?.listType ?? '') ? body!.listType! : undefined
  const label = ['None', 'everyone', 'teen', 'adult'].includes(body?.label ?? '') ? body!.label! : undefined
  const uniqueIds = [...new Set(ids)]
  const files = await getFilesByIds(c.env.DB, uniqueIds, false, imgbedFileScope(actor))
  const owned = new Set(files.map((file) => file.id))
  const okById = new Map<string, boolean>()
  const ownedIds = uniqueIds.filter((id) => owned.has(id))
  const now = Date.now()
  for (let offset = 0; offset < ownedIds.length; offset += 50) {
    const chunk = ownedIds.slice(offset, offset + 50)
    const updated = await c.env.DB.batch(chunk.map((id) => c.env.DB.prepare(
      `UPDATE imgbed_files SET
         list_type = COALESCE(?2, list_type), label = COALESCE(?3, label), updated_at = ?4
       WHERE id = ?1 AND deleted_at IS NULL`,
    ).bind(id, listType ?? null, label ?? null, now)))
    chunk.forEach((id, index) => okById.set(id, (updated[index]?.meta.changes ?? 0) > 0))
  }
  const results = ids.map((id) => ({ id, ok: okById.get(id) ?? false }))
  return c.json({ results }, results.every((result) => result.ok) ? 200 : 207)
})

imgbedManageRoutes.post('/manage/files/publish', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { ids?: unknown; published?: unknown } | null
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id): id is string => typeof id === 'string').slice(0, 1000) : []
  if (!ids.length || typeof body?.published !== 'boolean') throw ApiError.badRequest('ids and published are required')
  const files = await getFilesByIds(c.env.DB, ids, false, imgbedFileScope(actor))
  const owned = new Set(files.map((file) => file.id))
  const results: { id: string; ok: boolean }[] = ids.filter((id) => !owned.has(id)).map((id) => ({ id, ok: false }))
  const ownedIds = ids.filter((id) => owned.has(id))
  const now = Date.now()
  for (let offset = 0; offset < ownedIds.length; offset += 50) {
    const chunk = ownedIds.slice(offset, offset + 50)
    const updated = await c.env.DB.batch(chunk.map((id) => c.env.DB.prepare(
      'UPDATE imgbed_files SET gallery_published = ?2, updated_at = ?3 WHERE id = ?1 AND deleted_at IS NULL',
    ).bind(id, body.published ? 1 : 0, now)))
    results.push(...chunk.map((id, index) => ({ id, ok: (updated[index]?.meta.changes ?? 0) > 0 })))
  }
  results.sort((left, right) => ids.indexOf(left.id) - ids.indexOf(right.id))
  return c.json({ results }, results.every((result) => result.ok) ? 200 : 207)
})

imgbedManageRoutes.post('/manage/files/rename', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { id?: string; newId?: string } | null
  if (!body?.id || !body.newId) throw ApiError.badRequest('id and newId are required')
  const file = await getFile(c.env.DB, body.id, false, imgbedFileScope(actor))
  if (!file) throw ApiError.notFound('File not found')
  const newId = sanitizeFolderPath(body.newId)
  if (!newId || newId.startsWith('/')) throw ApiError.badRequest('newId is invalid')
  if (newId !== body.id && await fileExists(c.env.DB, newId)) throw ApiError.conflict('The target file already exists')
  if (file.source === 'external') {
    await renameFileRow(c.env.DB, file.id, newId, '')
  } else {
    const channel = await resolveFileChannel(c.env, c.env.DB, file)
    if (!channel) throw ApiError.badRequest('The file channel is not configured')
    await moveWholeFile(c.env, channel, file, newId, file.fileType, (objectKey) => renameFileRow(c.env.DB, file.id, newId, objectKey))
  }
  const renamed = await getFile(c.env.DB, newId)
  return c.json(renamed ? redactImgbedFile(renamed, actorCanManage(actor)) : null)
})

imgbedManageRoutes.post('/manage/files/move', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { ids?: string[]; dist?: string; folder?: string } | null
  const dist = sanitizeFolderPath(body?.dist ?? '')
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string') : body?.folder ? [body.folder] : []
  if (!ids.length) throw ApiError.badRequest('ids are required')
  if (ids.length > 50) throw ApiError.tooLarge('Move at most 50 files at once')
  const files = []
  for (const id of ids) {
    const file = await getFile(c.env.DB, id, false, imgbedFileScope(actor))
    if (!file) throw ApiError.notFound(`File not found: ${id}`)
    files.push(file)
  }
  const targets = new Set<string>()
  for (const file of files) {
    const newId = dist ? `${dist}/${file.id.split('/').pop()}` : file.id.split('/').pop()!
    if (targets.has(newId)) throw ApiError.conflict(`Multiple files map to ${newId}`)
    if (newId !== file.id && await fileExists(c.env.DB, newId)) throw ApiError.conflict(`The target file already exists: ${newId}`)
    targets.add(newId)
  }
  const processed: { id: string; newId: string }[] = []
  const failed: { id: string; error: string }[] = []
  for (const file of files) {
    const newId = dist ? `${dist}/${file.id.split('/').pop()}` : file.id.split('/').pop()!
    try {
      if (file.source === 'external') {
        await renameFileRow(c.env.DB, file.id, newId, '')
      } else {
        const channel = await resolveFileChannel(c.env, c.env.DB, file)
        if (!channel) throw new Error('channel_not_configured')
        await moveWholeFile(c.env, channel, file, newId, file.fileType, (objectKey) => renameFileRow(c.env.DB, file.id, newId, objectKey))
      }
      processed.push({ id: file.id, newId })
    } catch (error) {
      failed.push({ id: file.id, error: error instanceof Error ? error.message : 'move_failed' })
    }
  }
  return c.json({ processed, failed })
})

imgbedManageRoutes.post('/manage/files/delete', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { ids?: string[] } | null
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string') : []
  if (!ids.length) throw ApiError.badRequest('ids are required')
  if (ids.length > 1000) throw ApiError.tooLarge('Delete at most 1000 files at once')
  const files = await getFilesByIds(c.env.DB, ids, false, imgbedFileScope(actor))
  const byId = new Map(files.map((file) => [file.id, file]))
  const failed: { id: string; error: string }[] = ids.filter((id) => !byId.has(id)).map((id) => ({ id, error: 'not_found' }))
  const deleted = await softDeleteFiles(c.env.DB, files.map((file) => file.id))
  if (deleted) invalidateChannelUsage()
  return c.json({ deleted, failed }, failed.length ? 207 : 200)
})

imgbedManageRoutes.delete('/manage/files', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const url = new URL(c.req.url)
  const id = url.searchParams.get('id') ?? ''
  if (!id) throw ApiError.badRequest('id is required')
  const folder = url.searchParams.get('folder') === 'true'
  const scope = imgbedFileScope(actor)
  let files: ImgbedFile[]
  if (folder) {
    const probe = await listFiles(c.env.DB, { dir: id, count: 1, recursive: true }, scope)
    if (probe.totalCount > 2000) throw ApiError.tooLarge('Delete at most 2000 files from a folder at once')
    files = []
    for (let start = 0; start < probe.totalCount; start += 500) {
      const page = await listFiles(c.env.DB, { dir: id, start, count: 500, recursive: true, skipDirectories: true }, scope)
      files.push(...page.files)
      if (page.files.length < 500) break
    }
  } else {
    files = await getFile(c.env.DB, id, false, scope).then((file) => file ? [file] : [])
  }
  if (!files.length) throw ApiError.notFound('File not found')
  const deleted = await softDeleteFiles(c.env.DB, files.map((file) => file.id))
  if (deleted) invalidateChannelUsage()
  return c.json({ deleted, failed: 0, errors: [] })
})

imgbedManageRoutes.get('/manage/trash', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const url = new URL(c.req.url)
  const start = Math.max(0, Number(url.searchParams.get('start') ?? 0))
  const count = Math.max(1, Math.min(200, Number(url.searchParams.get('count') ?? 50)))
  const result = await listFiles(c.env.DB, {
    deleted: true, start, count, recursive: true, skipDirectories: true, sort: 'deletedAt', sortOrder: 'desc',
  }, imgbedFileScope(actor))
  const privileged = actorCanManage(actor)
  return c.json({ ...result, files: result.files.map((file) => redactImgbedFile(file, privileged)) })
})

imgbedManageRoutes.post('/manage/trash/restore', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { ids?: string[] } | null
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string') : []
  if (!ids.length) throw ApiError.badRequest('ids are required')
  if (ids.length > 1000) throw ApiError.tooLarge('Restore at most 1000 files at once')
  const files = await getFilesByIds(c.env.DB, ids, true, imgbedFileScope(actor))
  const trashIds = new Set(files.filter((file) => file.deletedAt !== null).map((file) => file.id))
  const failed: { id: string; error: string }[] = ids.filter((id) => !trashIds.has(id)).map((id) => ({ id, error: 'not_in_trash' }))
  const restored = await restoreTrashFiles(c.env.DB, [...trashIds])
  if (restored) invalidateChannelUsage()
  return c.json({ restored, failed }, failed.length ? 207 : 200)
})

imgbedManageRoutes.delete('/manage/trash', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { ids?: string[] } | null
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string') : []
  if (!ids.length) throw ApiError.badRequest('ids are required')
  if (ids.length > 100) throw ApiError.tooLarge('Permanently delete at most 100 files at once')
  const files = await getFilesByIds(c.env.DB, ids, true, imgbedFileScope(actor))
  const trashIds = new Set(files.filter((file) => file.deletedAt !== null).map((file) => file.id))
  const failed: { id: string; error: string }[] = ids.filter((id) => !trashIds.has(id)).map((id) => ({ id, error: 'not_in_trash' }))
  const result = await purgeFiles(c.env, files.filter((file) => trashIds.has(file.id)))
  failed.push(...result.failed)
  if (result.deletedIds.length) invalidateChannelUsage()
  return c.json({ deleted: result.deletedIds.length, failed }, failed.length ? 207 : 200)
})

imgbedManageRoutes.post('/manage/files/copy-links', async (c) => {
  const actor = await requireImgbedActor(c, 'list')
  const body = await c.req.json().catch(() => null) as { ids?: string[]; format?: string } | null
  const format = (IMGBED_LINK_FORMATS as readonly string[]).includes(body?.format ?? '') ? body!.format as ImgbedLinkFormat : 'originUrl'
  const page = await getSettingsGroup(c.env.DB, 'page')
  const base = fileBaseUrl(page.urlPrefix, new URL(c.req.url).origin)
  const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string') : []
  if (ids.length > 1000) throw ApiError.tooLarge('Copy at most 1000 links at once')
  const files = new Map((await getFilesByIds(c.env.DB, ids, false, imgbedFileScope(actor))).map((file) => [file.id, file]))
  const channelCache = new Map<string, Awaited<ReturnType<typeof resolveFileChannel>>>()
  const links: string[] = []
  for (const id of ids) {
    const file = files.get(id)
    if (!file) continue
    let publicUrl = ''
    if (format === 'publicUrl') {
      const cacheKey = file.channelId ? `id:${file.channelId}` : `name:${file.source}:${file.channelName}`
      let channel = channelCache.get(cacheKey)
      if (channel === undefined) {
        channel = await resolveFileChannel(c.env, c.env.DB, file)
        channelCache.set(cacheKey, channel)
      }
      if (channel?.config.directUrlEnabled === true) {
        const prefix = String(channel.config.publicUrl ?? channel.config.cdnDomain ?? '').trim()
        publicUrl = channelPublicUrlFor(file, { type: channel.type, publicUrl: prefix })
      }
    }
    links.push(linkFor(file, format, base, publicUrl))
  }
  return c.json({ links: links.join('\n'), count: links.length })
})

imgbedManageRoutes.get('/directory-tree', async (c) => {
  const actor = await requireImgbedActor(c, 'list')
  return c.json({ tree: directoryTree(await allDirectories(c.env.DB, imgbedFileScope(actor))) })
})

imgbedManageRoutes.get('/manage/tags', async (c) => {
  const actor = await requireImgbedActor(c, 'list')
  const id = new URL(c.req.url).searchParams.get('id') ?? ''
  if (!await getFile(c.env.DB, id, false, imgbedFileScope(actor))) throw ApiError.notFound('File not found')
  return c.json({ fileId: id, tags: await getFileTags(c.env.DB, id) })
})

async function applyTags(c: { env: AppBindings['Bindings']; req: { json: () => Promise<unknown> } }, actor: ImgbedActor | null, actionOverride?: 'set' | 'add' | 'remove') {
  const body = await c.req.json().catch(() => null) as { id?: string; ids?: string[]; tags?: string[]; action?: string } | null
  const action = actionOverride ?? (['set', 'add', 'remove'].includes(body?.action ?? '') ? body!.action as 'set' | 'add' | 'remove' : 'add')
  const tags = normalizeTags(Array.isArray(body?.tags) ? body!.tags : [])
  const rawIds = Array.isArray(body?.ids) ? body!.ids : body?.id ? [body.id] : []
  const ids = [...new Set(rawIds.filter((id): id is string => typeof id === 'string').slice(0, 1000))]
  if (!ids.length) throw ApiError.badRequest('id is required')
  const files = await getFilesByIds(c.env.DB, ids, false, imgbedFileScope(actor))
  const owned = new Set(files.map((file) => file.id))
  const ownedIds = ids.filter((id) => owned.has(id))
  const existing = await tagsByFile(c.env.DB, ownedIds)
  const finalTags = new Map<string, string[]>()
  const batches: D1PreparedStatement[][] = []
  let current: D1PreparedStatement[] = []
  const flush = (): void => {
    if (!current.length) return
    batches.push(current)
    current = []
  }
  const now = Date.now()
  for (const id of ownedIds) {
    const before = existing.get(id) ?? []
    const next = action === 'set'
      ? [...tags].sort()
      : action === 'add'
        ? [...new Set([...before, ...tags])].sort()
        : before.filter((tag) => !tags.includes(tag))
    finalTags.set(id, next)
    const block: D1PreparedStatement[] = []
    if (action === 'set') {
      block.push(c.env.DB.prepare('DELETE FROM imgbed_file_tags WHERE file_id = ?1').bind(id))
      for (const tag of next) block.push(c.env.DB.prepare('INSERT OR IGNORE INTO imgbed_file_tags (file_id, tag, created_at) VALUES (?1, ?2, ?3)').bind(id, tag, now))
    } else if (action === 'add') {
      for (const tag of next) if (!before.includes(tag)) block.push(c.env.DB.prepare('INSERT OR IGNORE INTO imgbed_file_tags (file_id, tag, created_at) VALUES (?1, ?2, ?3)').bind(id, tag, now))
    } else {
      for (const tag of tags) if (before.includes(tag)) block.push(c.env.DB.prepare('DELETE FROM imgbed_file_tags WHERE file_id = ?1 AND tag = ?2').bind(id, tag))
    }
    block.push(c.env.DB.prepare('UPDATE imgbed_files SET updated_at = ?2 WHERE id = ?1').bind(id, now))
    if (current.length && current.length + block.length > 100) flush()
    current.push(...block)
  }
  flush()
  for (const batch of batches) await c.env.DB.batch(batch)
  return ids.map((id) => ({ id, tags: owned.has(id) ? finalTags.get(id) ?? [] : [], ok: owned.has(id) }))
}

async function applyTagsRoute(c: Context<AppBindings>): Promise<Response> {
  const actor = await requireImgbedActor(c, 'delete')
  const results = await applyTags(c, actor)
  return c.json({ results }, results.every((result) => result.ok) ? 200 : 207)
}

imgbedManageRoutes.post('/manage/tags', applyTagsRoute)
imgbedManageRoutes.post('/manage/tags/batch', applyTagsRoute)

imgbedManageRoutes.get('/manage/tags/autocomplete', async (c) => {
  const actor = await requireImgbedActor(c, 'list')
  const url = new URL(c.req.url)
  const prefix = (url.searchParams.get('prefix') ?? '').toLowerCase()
  const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') ?? 20)))
  return c.json({ tags: await autocompleteTags(c.env.DB, prefix, limit, imgbedFileScope(actor)) })
})

imgbedManageRoutes.get('/manage/tags/colors', async (c) => {
  await requireImgbedActor(c, 'list')
  const values = new URL(c.req.url).searchParams.getAll('tags').flatMap((value) => value.split(','))
  if (!values.length) return c.json({ colors: await listAllTagColors(c.env.DB) })
  if (values.length > 100) throw ApiError.tooLarge('Query at most 100 tag colors at once')
  const names = values.map((value) => {
    const name = normalizeTag(value)
    if (!name) throw ApiError.badRequest('Invalid tag name')
    return name
  })
  return c.json({ colors: await listTagColors(c.env.DB, names) })
})

async function readTagColorInput(c: ImgbedContext): Promise<{ name: string; color: ImgbedTagColor }> {
  const body = await c.req.json().catch(() => null) as { name?: unknown; color?: unknown } | null
  const name = normalizeTag(typeof body?.name === 'string' ? body.name : '')
  const color = normalizeImgbedTagColor(body?.color)
  if (!name || !color) throw ApiError.badRequest('A valid tag name and palette color are required')
  return { name, color }
}

imgbedManageRoutes.post('/manage/tags/colors', async (c) => {
  await requireImgbedActor(c, 'manage')
  const { name, color } = await readTagColorInput(c)
  return c.json({ tag: await upsertTagColor(c.env.DB, name, color) }, 201)
})

imgbedManageRoutes.patch('/manage/tags/colors', async (c) => {
  await requireImgbedActor(c, 'manage')
  const { name, color } = await readTagColorInput(c)
  return c.json({ tag: await upsertTagColor(c.env.DB, name, color) })
})

imgbedManageRoutes.delete('/manage/tags/colors', async (c) => {
  await requireImgbedActor(c, 'manage')
  const name = normalizeTag(new URL(c.req.url).searchParams.get('name') ?? '')
  if (!name) throw ApiError.badRequest('Invalid tag name')
  if (!await deleteTagColor(c.env.DB, name)) throw ApiError.notFound('Tag color not found')
  return c.json({ deleted: true })
})

imgbedManageRoutes.post('/manage/tags/apply', async (c) => {
  const actor = await requireImgbedActor(c, 'delete')
  const body = await c.req.json().catch(() => null) as { items?: { fileId: string; tags: string[]; sourceIdentity?: string }[] } | null
  const items = Array.isArray(body?.items) ? body!.items.slice(0, 50) : []
  if (!items.length) throw ApiError.badRequest('items are required')
  const results: unknown[] = []
  for (const item of items) {
    const file = await getFile(c.env.DB, item.fileId, false, imgbedFileScope(actor))
    if (!file) { results.push({ fileId: item.fileId, saved: false, error: 'not_found' }); continue }
    if (item.sourceIdentity && await fileIdentity(file) !== item.sourceIdentity) {
      results.push({ fileId: item.fileId, saved: false, error: 'file_changed' })
      continue
    }
    const tags = normalizeTags(item.tags ?? [])
    await addFileTags(c.env.DB, item.fileId, tags)
    results.push({ fileId: item.fileId, saved: true, tags: await getFileTags(c.env.DB, item.fileId), changed: tags.length > 0 })
  }
  return c.json({ results }, results.every((result) => (result as { saved: boolean }).saved) ? 200 : 207)
})

imgbedManageRoutes.get('/manage/backup', async (c) => {
  await requireImgbedActor(c, 'manage')
  const encoder = new TextEncoder()
  const timestamp = Date.now()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const push = (chunk: string): void => { controller.enqueue(encoder.encode(chunk)) }
      try {
        push(`{"format":"inkstone-imgbed-backup","version":2,"timestamp":${timestamp},"files":[`)
        const objects: Record<string, unknown>[] = []
        let after: { createdAt: number; id: string } | null = null
        let first = true
        while (true) {
          const page = await listFilesForBackup(c.env.DB, after, 500)
          for (const file of page) {
            push((first ? '' : ',') + JSON.stringify(fileForBackup(file)))
            objects.push({
              fileId: file.id,
              objectKey: file.objectKey,
              thumbnailKey: file.thumbnailKey,
              sizeBytes: file.sizeBytes,
              sha256: file.sha256,
              fileType: file.fileType,
              source: file.source,
              channelId: file.channelId,
            })
            first = false
          }
          if (page.length < 500) break
          const last = page[page.length - 1]!
          after = { createdAt: last.createdAt, id: last.id }
        }
        push(`],"objects":${JSON.stringify(objects)}`)
        const extras = await readBackupExtras(c.env.DB)
        push(`,"shares":${JSON.stringify(extras.shares)}`)
        push(`,"albums":${JSON.stringify(extras.albums)}`)
        push(`,"albumFiles":${JSON.stringify(extras.albumFiles)}`)
        push(`,"davDirectories":${JSON.stringify(extras.davDirectories)}`)
        push(`,"davProperties":${JSON.stringify(extras.davProperties)}`)
        push(`,"tagColors":${JSON.stringify(await listAllTagColors(c.env.DB))}`)
        push(',"settings":')
        const settings = {
          page: await getSettingsGroup(c.env.DB, 'page'),
          upload: await getSettingsGroup(c.env.DB, 'upload'),
          security: await getSettingsGroup(c.env.DB, 'security'),
          others: await getSettingsGroup(c.env.DB, 'others'),
          ai: await getSettingsGroup(c.env.DB, 'ai'),
        }
        settings.security.moderate.moderateContentApiKey = ''
        settings.others.webDAV.passwordHash = ''
        push(JSON.stringify(settings))
        push('}')
        controller.close()
      } catch (error) {
        controller.error(error instanceof Error ? error : new Error('backup_failed'))
      }
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="imgbed-backup-${new Date(timestamp).toISOString().slice(0, 10)}.json"`,
      'Cache-Control': 'no-store',
    },
  })
})

imgbedManageRoutes.get('/manage/backup/object', async (c) => {
  await requireImgbedActor(c, 'manage')
  const url = new URL(c.req.url)
  const id = url.searchParams.get('id') ?? ''
  if (!id) throw ApiError.badRequest('id is required')
  const file = await getFile(c.env.DB, id, true)
  if (!file) throw ApiError.notFound('File not found')
  if (url.searchParams.get('thumbnail') === '1') {
    if (!file.thumbnailKey || !c.env.FILES) throw ApiError.notFound('Thumbnail not found')
    const thumbnail = await c.env.FILES.get(file.thumbnailKey)
    if (!thumbnail) throw ApiError.notFound('Thumbnail not found')
    const headers = new Headers()
    thumbnail.writeHttpMetadata(headers)
    headers.set('Cache-Control', 'private, no-store')
    return new Response(thumbnail.body, { headers })
  }
  if (file.source === 'external') throw ApiError.badRequest('External files have no stored object')
  const channel = await resolveFileChannel(c.env, c.env.DB, file)
  if (!channel) throw new StorageError('The upload channel is no longer configured', 503)
  const response = await getWholeFile(c.env, channel, file)
  if (!response) throw ApiError.notFound('Object not found')
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'private, no-store')
  return new Response(response.body, { status: response.status, headers })
})

imgbedManageRoutes.post('/manage/restore', async (c) => {
  await requireImgbedActor(c, 'manage')
  type RestoreBody = {
    format?: string; version?: number; files?: Record<string, unknown>[]; settings?: Record<string, unknown>
    shares?: Record<string, unknown>[]; albums?: Record<string, unknown>[]; albumFiles?: Record<string, unknown>[]
    davDirectories?: Record<string, unknown>[]; davProperties?: Record<string, unknown>[]
    tagColors?: Record<string, unknown>
  }
  let body: RestoreBody | null = null
  try {
    body = await readUploadJson<RestoreBody>(c.req.raw, IMGBED_RESTORE_JSON_MAX_BYTES)
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) throw error
  }
  if (body?.format !== 'inkstone-imgbed-backup' || (body.version !== 1 && body.version !== 2)) throw ApiError.badRequest('Unsupported backup format')
  if (body.files !== undefined && !Array.isArray(body.files)) throw ApiError.badRequest('files must be an array')
  if (body.settings !== undefined && (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings))) throw ApiError.badRequest('settings must be an object')
  for (const key of ['shares', 'albums', 'albumFiles', 'davDirectories', 'davProperties'] as const) {
    if (body[key] !== undefined && !Array.isArray(body[key])) throw ApiError.badRequest(`${key} must be an array`)
  }
  if (body.tagColors !== undefined && (!body.tagColors || typeof body.tagColors !== 'object' || Array.isArray(body.tagColors))) throw ApiError.badRequest('tagColors must be an object')
  const files = body.files ?? []
  if (files.length > 50) throw ApiError.tooLarge('Restore at most 50 files per request')
  let restoredFiles = 0
  const fileErrors: { id: string; error: string }[] = []
  for (const raw of files) {
    const id = sanitizeFolderPath(String(raw.id ?? ''))
    try {
      if (!id) throw new Error('invalid id')
      const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now()
      const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt
      const sha256 = raw.sha256 === null || raw.sha256 === undefined
        ? null
        : typeof raw.sha256 === 'string' && /^[a-f0-9]{64}$/.test(raw.sha256) ? raw.sha256 : null
      if (raw.sha256 !== null && raw.sha256 !== undefined && sha256 === null) throw new Error('invalid sha256')
      const fileType = String(raw.fileType ?? 'application/octet-stream')
      if (!isKnownImgbedMimeType(fileType)) throw new Error('invalid file type')
      const channel = String(raw.channel ?? 'CloudflareR2')
      if (!isKnownImgbedChannel(channel)) throw new Error('invalid channel')
      const listType = String(raw.listType ?? 'None')
      if (!['None', 'White', 'Block'].includes(listType)) throw new Error('invalid list type')
      const label = String(raw.label ?? 'None')
      if (!['None', 'everyone', 'teen', 'adult'].includes(label)) throw new Error('invalid label')
      let externalLink: string | null = null
      if (raw.externalLink !== null && raw.externalLink !== undefined && raw.externalLink !== '') {
        if (typeof raw.externalLink !== 'string') throw new Error('invalid external link')
        externalLink = (await assertExternalHttpUrl(raw.externalLink)).href
      }
      await insertFile(c.env.DB, {
        id,
        objectKey: String(raw.objectKey ?? ''),
        thumbnailKey: String(raw.thumbnailKey ?? ''),
        fileName: String(raw.fileName ?? id.split('/').pop() ?? id),
        fileType,
        category: typeof raw.category === 'string' && ['images', 'videos', 'audios', 'txt', 'documents', 'archives', 'other'].includes(raw.category) ? raw.category : undefined,
        sizeBytes: Number(raw.sizeBytes ?? 0),
        sha256,
        width: raw.width === null || raw.width === undefined ? null : Number(raw.width),
        height: raw.height === null || raw.height === undefined ? null : Number(raw.height),
        uploadIp: typeof raw.uploadIp === 'string' ? raw.uploadIp : null,
        uploadAddress: typeof raw.uploadAddress === 'string' ? raw.uploadAddress : null,
        listType,
        label,
        source: String(raw.source ?? 'upload'),
        externalLink,
        channel,
        channelName: String(raw.channelName ?? 'R2'),
        channelId: String(raw.channelId ?? ''),
        isChunked: raw.isChunked === true || raw.isChunked === 1,
        parts: Array.isArray(raw.parts) ? raw.parts as ImgbedPart[] : null,
        uploaderId: typeof raw.uploaderId === 'string' ? raw.uploaderId : null,
        galleryPublished: raw.galleryPublished === undefined ? true : raw.galleryPublished === true || raw.galleryPublished === 1,
        viewCount: Number.isFinite(Number(raw.viewCount)) ? Math.max(0, Number(raw.viewCount)) : 0,
        bandwidthBytes: Number.isFinite(Number(raw.bandwidthBytes)) ? Math.max(0, Number(raw.bandwidthBytes)) : 0,
        createdAt,
      })
      if (Array.isArray(raw.tags)) await replaceFileTags(c.env.DB, id, normalizeTags(raw.tags.map(String)))
      await restoreFileState(c.env.DB, id, {
        createdAt,
        updatedAt,
        favorite: raw.favorite === true || raw.favorite === 1,
        pinned: raw.pinned === true || raw.pinned === 1,
        deletedAt: typeof raw.deletedAt === 'number' && Number.isFinite(raw.deletedAt) ? raw.deletedAt : null,
      })
      restoredFiles++
    } catch (error) {
      fileErrors.push({ id, error: error instanceof Error ? error.message : 'restore_failed' })
    }
  }
  for (const [rawName, rawColor] of Object.entries(body.tagColors ?? {})) {
    const name = normalizeTag(rawName)
    const color = normalizeImgbedTagColor(rawColor)
    if (!name || !color) throw ApiError.badRequest('Invalid tag color entry')
    await upsertTagColor(c.env.DB, name, color)
  }
  let restoredSettings = 0
  const settingErrors: { group: string; error: string }[] = []
  if (body.settings) {
    for (const group of ['page', 'upload', 'security', 'others', 'ai'] as const) {
      const value = body.settings[group]
      if (value === undefined) continue
      try {
        const previous = await getSettingsGroup(c.env.DB, group)
        const parsed = parseSettingsGroup(group, value, previous)
        if (group === 'security') {
          const next = parsed as ImgbedSecuritySettings
          next.moderate.moderateContentApiKey = (previous as ImgbedSecuritySettings).moderate.moderateContentApiKey
        }
        if (group === 'others') {
          const next = parsed as ImgbedOthersSettings
          next.webDAV.passwordHash = (previous as ImgbedOthersSettings).webDAV.passwordHash
        }
        await saveSettingsGroup(c.env.DB, group, parsed)
        if (group === 'security') invalidateImgbedCorsSecurity(c.env.DB)
        restoredSettings++
      } catch (error) {
        settingErrors.push({ group, error: error instanceof Error ? error.message : 'restore_failed' })
      }
    }
  }
  const backupErrors: { scope: string; error: string }[] = []
  let restoredExtras: Awaited<ReturnType<typeof restoreBackupExtras>> | null = null
  try {
    restoredExtras = await restoreBackupExtras(c.env.DB, body as unknown as Partial<ImgbedBackupExtras>)
  } catch (error) {
    backupErrors.push({ scope: 'extras', error: error instanceof Error ? error.message : 'restore_failed' })
  }
  return c.json({
    restoredFiles,
    failedFiles: fileErrors.length,
    fileErrors,
    restoredSettings,
    settingErrors,
    restoredExtras,
    backupErrors,
  }, fileErrors.length || settingErrors.length || backupErrors.length ? 207 : 200)
})

imgbedManageRoutes.get('/manage/customers', async (c) => {
  await requireImgbedActor(c, 'manage')
  const url = new URL(c.req.url)
  const start = Math.max(0, Number(url.searchParams.get('start') ?? 0))
  const count = Math.max(1, Math.min(200, Number(url.searchParams.get('count') ?? 20)))
  const rows = await customerRows(c.env.DB, start, count)
  const blockedEntries = await blockedIps(c.env.DB)
  return c.json({
    customers: rows.map((row) => ({ ...row, blocked: isIpBlockedByEntries(row.ip, blockedEntries) })),
    blocked: blockedEntries,
  })
})

imgbedManageRoutes.get('/manage/customers/files', async (c) => {
  await requireImgbedActor(c, 'manage')
  const url = new URL(c.req.url)
  const ip = url.searchParams.get('ip') ?? ''
  if (!ip) throw ApiError.badRequest('ip is required')
  const start = Math.max(0, Number(url.searchParams.get('start') ?? 0))
  const count = Math.max(1, Math.min(200, Number(url.searchParams.get('count') ?? 20)))
  return c.json(await filesByIp(c.env.DB, ip, start, count))
})

imgbedManageRoutes.post('/manage/customers/blocked-ips', async (c) => {
  await requireImgbedActor(c, 'manage')
  const body = await c.req.json().catch(() => null) as { ip?: unknown } | null
  if (typeof body?.ip !== 'string' || !body.ip || body.ip.length > 64) throw ApiError.badRequest('ip is required')
  await blockIp(c.env.DB, body.ip)
  return c.json({ ok: true })
})

imgbedManageRoutes.delete('/manage/customers/blocked-ips', async (c) => {
  await requireImgbedActor(c, 'manage')
  const ip = new URL(c.req.url).searchParams.get('ip') ?? ''
  if (!ip) throw ApiError.badRequest('ip is required')
  await unblockIp(c.env.DB, ip)
  return c.json({ ok: true })
})
