/** Email folder, tag, list, and message operation route registration. */
import type { Hono } from 'hono'
import type { AppBindings } from '../env'
import { EMAIL_BATCH_MAX_MESSAGES, EMAIL_BATCH_ORGANIZE_MAX_MESSAGES, EMAIL_MATCH_MAX_MESSAGES, EmailBatchOrganizeResult, EmailBatchResult, EmailListResponse, EmailMailboxStats, EmailMatchResult, EmailSnoozeResult, EmailUndoResult } from '@shared/email/model'
import { emailFolderDepthAllowed, emailFolderNameTaken, emailFolderSubtreeHeight, emailFolderWouldCycle } from '@shared/email/folders'
import { emailUnsubscribeAction } from '@shared/email/unsubscribe'
import { parseEmailSearchExclusions } from '@shared/email/search'
import { accountTimeZone } from '../db/schema-todo'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { deleteEmailAttachmentsForMessages, loadEmailAttachments, sumEmailAttachmentBytes } from '../email/attachments'
import { FolderPatch, TagPatch, TagRow } from '../email/mailbox-store'
import { emailMailbox } from '../email/mailbox-stub'
import { folderMatchOptions, readEmailMatchScope, searchMatchOptions } from '../email/match-options'
import { UNSUBSCRIBE_MAX_RESPONSE_BYTES, UNSUBSCRIBE_TIMEOUT_MS, booleanQuery, dateQuery, folderNotFound, folderRefs, followUpAt, matchFolder, messageAttachments, messageIdParam, messageNotFound, pageParams, parseHeaders, rawMimeResponse, readBatchAction, readBatchOrganizeAction, readCapped, readColor, readFolderName, readSortOrder, readTagPath, removeRawMimes, requireAccount, resolveFolder, snoozeUntil, tagIdParam, tagNotFound, tagQuery, toFolder, toMessage, toSummary, toTag, SummaryRow } from './email-support'
import { resolvePublicRemoteUrl } from '../email/public-url'

/** Email folder, tag, list, and message operation route registration. */
export function registerEmailMailboxRoutes(emailRoutes: Hono<AppBindings>): void {
emailRoutes.get('/accounts/:id/folders', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const folders = await emailMailbox(c.env, row.id).getFolders()
  return c.json(folders.map(toFolder))
})

emailRoutes.post('/accounts/:id/folders', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const body = await readJson<{ name?: unknown; parentId?: unknown; color?: unknown }>(c, JSON_BODY_LIMITS.small)
  const name = readFolderName(body.name)
  const folders = await mailbox.getFolders()
  let parentId: string | null = null
  if (body.parentId !== undefined && body.parentId !== null) {
    if (typeof body.parentId !== 'string' || !body.parentId.trim()) {
      throw ApiError.badRequest('The parent folder must be a string or null')
    }
    const parent = matchFolder(folders, body.parentId)
    if (!parent) throw folderNotFound()
    parentId = parent.id
  }
  const refs = folderRefs(folders)
  if (!emailFolderDepthAllowed(refs, parentId)) {
    throw ApiError.badRequest('Folder nesting is limited to 5 levels')
  }
  if (emailFolderNameTaken(refs, parentId, name)) {
    throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  }
  const folder = await mailbox.createFolder(name, parentId, readColor(body.color))
  if (!folder) throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  return c.json(toFolder(folder), 201)
})

emailRoutes.patch('/accounts/:id/folders/:folderId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folders = await mailbox.getFolders()
  const folder = matchFolder(folders, c.req.param('folderId') ?? '')
  if (!folder) throw folderNotFound()
  if (!folder.is_deletable) throw new ApiError(400, 'email_folder_reserved', 'System folders cannot be changed')
  const body = await readJson<{ name?: unknown; parentId?: unknown; color?: unknown; sortOrder?: unknown }>(
    c,
    JSON_BODY_LIMITS.small,
  )
  const patch: FolderPatch = {}
  if (body.name !== undefined) patch.name = readFolderName(body.name)
  if (body.parentId !== undefined) {
    if (body.parentId === null) patch.parentId = null
    else if (typeof body.parentId === 'string' && body.parentId.trim()) {
      const parent = matchFolder(folders, body.parentId)
      if (!parent) throw folderNotFound()
      patch.parentId = parent.id
    } else {
      throw ApiError.badRequest('The parent folder must be a string or null')
    }
  }
  if (body.color !== undefined) patch.color = readColor(body.color)
  if (body.sortOrder !== undefined) patch.sortOrder = readSortOrder(body.sortOrder)
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('No folder changes were supplied')
  const refs = folderRefs(folders)
  if (patch.parentId !== undefined) {
    if (emailFolderWouldCycle(refs, folder.id, patch.parentId)) {
      throw ApiError.badRequest('A folder cannot be moved inside itself')
    }
    if (!emailFolderDepthAllowed(refs, patch.parentId, emailFolderSubtreeHeight(refs, folder.id))) {
      throw ApiError.badRequest('Folder nesting is limited to 5 levels')
    }
  }
  const nextParent = patch.parentId !== undefined ? patch.parentId : folder.parent_id ?? null
  const nextName = patch.name ?? folder.name
  if (emailFolderNameTaken(refs, nextParent, nextName, folder.id)) {
    throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  }
  const updated = await mailbox.updateFolder(folder.id, patch)
  if (!updated) {
    const latest = await mailbox.getFolders()
    if (!latest.some((entry) => entry.id === folder.id)) throw folderNotFound()
    throw new ApiError(409, 'email_folder_exists', 'A folder with that name already exists')
  }
  return c.json(toFolder(updated))
})

emailRoutes.delete('/accounts/:id/folders/:folderId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folder = await resolveFolder(mailbox, c.req.param('folderId') ?? '')
  if (!folder.is_deletable) throw new ApiError(400, 'email_folder_not_deletable', 'System folders cannot be deleted')
  const deleteEmails = booleanQuery(c.req.query('deleteEmails'), 'deleteEmails') ?? false
  const result = await mailbox.deleteFolder(folder.id, deleteEmails)
  if (!result) throw folderNotFound()
  if (result.deletedMessageIds.length) {
    const pending = await deleteEmailAttachmentsForMessages(c.env, c.get('userId'), result.deletedMessageIds)
    if (pending) console.warn('[inkstone] Email attachment cleanup is pending for a deleted folder')
    await removeRawMimes(c.env, c.get('userId'), row.id, result.deletedMessageIds, 'a deleted folder')
  }
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/tags', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const tags = await emailMailbox(c.env, row.id).listTags()
  return c.json(tags.map(toTag))
})

emailRoutes.post('/accounts/:id/tags', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<{ name?: unknown; color?: unknown }>(c, JSON_BODY_LIMITS.small)
  const name = readTagPath(body.name)
  const tag = await emailMailbox(c.env, row.id).createTag(name, readColor(body.color))
  if (!tag) throw new ApiError(409, 'conflict', 'A tag with that name already exists')
  return c.json(toTag(tag), 201)
})

emailRoutes.patch('/accounts/:id/tags/:tagId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const tag = await mailbox.getTag(tagIdParam(c.req.param('tagId') ?? ''))
  if (!tag) throw tagNotFound()
  const body = await readJson<{ name?: unknown; color?: unknown }>(c, JSON_BODY_LIMITS.small)
  const patch: TagPatch = {}
  if (body.name !== undefined) patch.name = readTagPath(body.name)
  if (body.color !== undefined) patch.color = readColor(body.color)
  if (Object.keys(patch).length === 0) throw ApiError.badRequest('No tag changes were supplied')
  const updated = await mailbox.updateTag(tag.id, patch)
  if (!updated) throw new ApiError(409, 'conflict', 'A tag with that name already exists')
  return c.json(toTag(updated))
})

emailRoutes.delete('/accounts/:id/tags/:tagId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const tagId = tagIdParam(c.req.param('tagId') ?? '')
  if (!(await mailbox.getTag(tagId))) throw tagNotFound()
  if (!(await mailbox.deleteTag(tagId))) throw tagNotFound()
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/:messageId/tags', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const messageId = messageIdParam(c.req.param('messageId') ?? '')
  if (!(await mailbox.getEmail(messageId))) throw messageNotFound()
  const body = await readJson<{ tagId?: unknown; path?: unknown }>(c, JSON_BODY_LIMITS.small)
  let tag: TagRow | null = null
  if (body.tagId !== undefined) {
    if (typeof body.tagId !== 'string' || !isValidId(body.tagId)) {
      throw ApiError.badRequest('The tag id is not valid')
    }
    tag = await mailbox.getTag(body.tagId)
  } else if (body.path !== undefined) {
    tag = await mailbox.findTagByPath(readTagPath(body.path))
  } else {
    throw ApiError.badRequest('A tag id or path is required')
  }
  if (!tag) throw tagNotFound()
  if (!(await mailbox.attachTag(messageId, tag.id))) throw messageNotFound()
  return c.body(null, 204)
})

emailRoutes.delete('/accounts/:id/emails/:messageId/tags/:tagId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const messageId = messageIdParam(c.req.param('messageId') ?? '')
  if (!(await mailbox.getEmail(messageId))) throw messageNotFound()
  const tagId = tagIdParam(c.req.param('tagId') ?? '')
  if (!(await mailbox.getTag(tagId))) throw tagNotFound()
  await mailbox.detachTag(messageId, tagId)
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/stats', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const [stats, deliveryMetrics] = await Promise.all([
    mailbox.mailboxStats(Date.now()),
    mailbox.deliveryMetrics(),
  ])
  const attachmentBytes = await sumEmailAttachmentBytes(c.env.DB, c.get('userId'), row.id)
  return c.json({ ...stats, attachmentBytes, deliveryMetrics } satisfies EmailMailboxStats)
})

emailRoutes.get('/accounts/:id/emails', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folderParam = c.req.query('folder')?.trim() ?? ''
  const threadId = c.req.query('thread_id')?.trim() || undefined
  const tag = tagQuery(c)
  const threaded = booleanQuery(c.req.query('threaded'), 'threaded') ?? false
  const important = booleanQuery(c.req.query('is_important'), 'is_important')
  const muted = booleanQuery(c.req.query('is_muted'), 'is_muted')
  const focused = booleanQuery(c.req.query('focused'), 'focused')
  const followUp = booleanQuery(c.req.query('is_followup'), 'is_followup')
  const snoozed = booleanQuery(c.req.query('is_snoozed'), 'is_snoozed')
  const isRead = booleanQuery(c.req.query('is_read'), 'is_read')
  let folder: string | undefined
  if (folderParam) folder = (await resolveFolder(mailbox, folderParam)).id
  else if (!threadId && !tag) folder = 'inbox'
  const { page, limit } = pageParams(c)
  const sortDirection = (c.req.query('sortDirection') ?? '').toUpperCase() === 'ASC' ? 'ASC' : 'DESC'
  const options = {
    folder,
    tag,
    threadId,
    important,
    muted,
    focused,
    followUp,
    snoozed,
    isRead,
    page,
    limit,
    sortColumn: c.req.query('sortColumn'),
    sortDirection,
  } as const
  const filtered = important !== undefined || muted !== undefined || focused !== undefined
    || followUp !== undefined || snoozed !== undefined || isRead !== undefined
  const grouped = threaded && Boolean(folder) && !threadId && !tag && !filtered
  const rows = grouped ? await mailbox.getThreadedEmails(options) : await mailbox.getEmails(options)
  const totalCount = grouped
    ? await mailbox.countThreadedEmails(folder!)
    : await mailbox.countEmails({ folder, tag, threadId, important, muted, focused, followUp, snoozed, isRead })
  return c.json({ emails: rows.map((entry) => toSummary(entry as unknown as SummaryRow)), totalCount })
})

emailRoutes.get('/accounts/:id/emails/:messageId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const message = await mailbox.getEmail(id)
  if (!message) throw messageNotFound()
  const [attachments, deliveryOperationId, deliveryEvents] = await Promise.all([
    messageAttachments(c.env, c.get('userId'), message),
    mailbox.deliveryOperationId(id),
    mailbox.deliveryEvents(id),
  ])
  return c.json({
    ...toMessage(message, attachments),
    deliveryOperationId,
    deliveryEvents,
  })
})

emailRoutes.get('/accounts/:id/emails/:messageId/raw', rawMimeResponse)

emailRoutes.on('HEAD', '/accounts/:id/emails/:messageId/raw', rawMimeResponse)

emailRoutes.patch('/accounts/:id/emails/:messageId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ read?: unknown; starred?: unknown; important?: unknown; muted?: unknown; focused?: unknown }>(
    c,
    JSON_BODY_LIMITS.small,
  )
  const patch: { read?: boolean; starred?: boolean; important?: boolean; muted?: boolean; focused?: boolean } = {}
  if (body.read !== undefined) {
    if (typeof body.read !== 'boolean') throw ApiError.badRequest('The read flag must be a boolean')
    patch.read = body.read
  }
  if (body.starred !== undefined) {
    if (typeof body.starred !== 'boolean') throw ApiError.badRequest('The starred flag must be a boolean')
    patch.starred = body.starred
  }
  if (body.important !== undefined) {
    if (typeof body.important !== 'boolean') throw ApiError.badRequest('The important flag must be a boolean')
    patch.important = body.important
  }
  if (body.muted !== undefined) {
    if (typeof body.muted !== 'boolean') throw ApiError.badRequest('The muted flag must be a boolean')
    patch.muted = body.muted
  }
  if (body.focused !== undefined) {
    if (typeof body.focused !== 'boolean') throw ApiError.badRequest('The focused flag must be a boolean')
    patch.focused = body.focused
  }
  if (Object.keys(patch).length === 0) {
    throw ApiError.badRequest('A read, starred, important, muted or focused flag is required')
  }
  const message = await emailMailbox(c.env, row.id).updateEmail(id, patch)
  if (!message) throw messageNotFound()
  return c.json(toMessage(message, await messageAttachments(c.env, c.get('userId'), message)))
})

emailRoutes.delete('/accounts/:id/emails/:messageId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const permanent = booleanQuery(c.req.query('permanent'), 'permanent') ?? false
  if (!permanent) {
    if (!(await mailbox.trashEmail(id))) throw messageNotFound()
    return c.body(null, 204)
  }
  if (!(await mailbox.deleteEmail(id))) throw messageNotFound()
  const pending = await deleteEmailAttachmentsForMessages(c.env, c.get('userId'), [id])
  if (pending) console.warn('[inkstone] Email attachment cleanup is pending for a deleted message')
  await removeRawMimes(c.env, c.get('userId'), row.id, [id], 'a deleted message')
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/:messageId/restore', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  if (!(await emailMailbox(c.env, row.id).restoreEmail(id))) {
    throw new ApiError(404, 'email_not_in_trash', 'Email is not in the trash')
  }
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/:messageId/unsubscribe', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ url?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (typeof body.url !== 'string') throw ApiError.badRequest('The unsubscribe address is required')
  const message = await emailMailbox(c.env, row.id).getEmail(id)
  if (!message) throw messageNotFound()
  const action = emailUnsubscribeAction(parseHeaders(message.raw_headers))
  if (!action?.oneClick || !action.url || action.url !== body.url) {
    throw ApiError.badRequest('This message does not offer one-click unsubscribe at that address')
  }
  const target = await resolvePublicRemoteUrl(action.url)
  if (!target) throw ApiError.badRequest('The unsubscribe address is not allowed')
  let response: Response
  try {
    response = await fetch(target, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(UNSUBSCRIBE_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'text/plain, */*',
      },
      body: 'List-Unsubscribe=One-Click',
    })
  } catch {
    throw new ApiError(502, 'email_unsubscribe_failed', 'The unsubscribe request could not be sent')
  }
  await readCapped(response, UNSUBSCRIBE_MAX_RESPONSE_BYTES)
  if (!response.ok) {
    throw new ApiError(502, 'email_unsubscribe_failed', 'The unsubscribe request was refused')
  }
  return c.json({ ok: true })
})

emailRoutes.post('/accounts/:id/emails/:messageId/snooze', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ until?: unknown }>(c, JSON_BODY_LIMITS.small)
  const until = snoozeUntil(body.until)
  const mailbox = emailMailbox(c.env, row.id)
  const message = await mailbox.getEmail(id)
  if (!message) throw messageNotFound()
  if (message.folder_id !== 'inbox' && message.folder_id !== 'archive') {
    const folder = (await mailbox.getFolders()).find((entry) => entry.id === message.folder_id)
    if (!folder?.is_deletable) throw ApiError.badRequest('This message cannot be snoozed')
  }
  const updated = await mailbox.snoozeEmail(id, until)
  if (!updated) throw messageNotFound()
  if (!updated.snoozed_until) throw new ApiError(500, 'internal', 'The message could not be snoozed')
  return c.json({
    id,
    snoozedUntil: new Date(updated.snoozed_until).toISOString(),
  } satisfies EmailSnoozeResult)
})

emailRoutes.delete('/accounts/:id/emails/:messageId/snooze', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const message = await emailMailbox(c.env, row.id).clearSnooze(id)
  if (!message) throw messageNotFound()
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/:messageId/follow-up', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ at?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (body.at === undefined) throw ApiError.badRequest('A follow-up time or null is required')
  const at = followUpAt(body.at)
  const message = await emailMailbox(c.env, row.id).setFollowUp(id, at)
  if (!message) throw messageNotFound()
  return c.json(toMessage(message, await messageAttachments(c.env, c.get('userId'), message)))
})

emailRoutes.post('/accounts/:id/emails/:messageId/move', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const id = messageIdParam(c.req.param('messageId') ?? '')
  const body = await readJson<{ folderId?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (typeof body.folderId !== 'string' || !body.folderId.trim()) {
    throw ApiError.badRequest('A target folder is required')
  }
  const mailbox = emailMailbox(c.env, row.id)
  const folder = await resolveFolder(mailbox, body.folderId)
  const moved = folder.id === 'trash' ? (await mailbox.trashEmail(id)) !== null : await mailbox.moveEmail(id, folder.id)
  if (!moved) throw messageNotFound()
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/emails/match', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<{ scope?: unknown; limit?: unknown }>(c, JSON_BODY_LIMITS.small)
  const scope = readEmailMatchScope(body.scope)
  let limit = EMAIL_MATCH_MAX_MESSAGES
  if (body.limit !== undefined) {
    if (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > EMAIL_MATCH_MAX_MESSAGES) {
      throw ApiError.badRequest(`The selection limit must be between 1 and ${EMAIL_MATCH_MAX_MESSAGES}`)
    }
    limit = body.limit
  }
  const mailbox = emailMailbox(c.env, row.id)
  if (scope.mode === 'search') {
    const timeZone = await accountTimeZone(c.env.DB, c.get('userId'))
    const match = await mailbox.findMatchingSearchIds(searchMatchOptions(scope, timeZone), limit)
    return c.json(match satisfies EmailMatchResult)
  }
  const folder = await resolveFolder(mailbox, scope.folderId ?? '')
  const { options, grouped } = folderMatchOptions(scope, folder.id)
  const match = await mailbox.findMatchingListIds(options, grouped, limit)
  return c.json(match satisfies EmailMatchResult)
})

emailRoutes.post('/accounts/:id/emails/batch-organize', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<{ ids?: unknown; action?: unknown; tagId?: unknown; until?: unknown }>(c, JSON_BODY_LIMITS.attachmentHub)
  if (!Array.isArray(body.ids) || body.ids.length === 0) {
    throw ApiError.badRequest('A non-empty list of message ids is required')
  }
  if (body.ids.length > EMAIL_BATCH_ORGANIZE_MAX_MESSAGES) {
    throw ApiError.badRequest(`At most ${EMAIL_BATCH_ORGANIZE_MAX_MESSAGES} messages can be changed at once`)
  }
  const ids: string[] = []
  for (const value of body.ids) {
    if (typeof value !== 'string' || !isValidId(value)) {
      throw ApiError.badRequest('Every message id must be valid')
    }
    if (!ids.includes(value)) ids.push(value)
  }
  const action = readBatchOrganizeAction(body.action)
  const mailbox = emailMailbox(c.env, row.id)
  let tagId: string | undefined
  if (action === 'tag' || action === 'untag') {
    if (typeof body.tagId !== 'string' || !isValidId(body.tagId)) {
      throw ApiError.badRequest('A tag id is required')
    }
    if (!(await mailbox.getTag(body.tagId))) throw tagNotFound()
    tagId = body.tagId
  }
  const until = action === 'snooze' ? snoozeUntil(body.until) : undefined
  const result = await mailbox.batchOrganize(
    ids,
    action,
    action === 'snooze' ? { until } : action === 'tag' || action === 'untag' ? { tagId } : {},
  )
  return c.json(result satisfies EmailBatchOrganizeResult)
})

emailRoutes.post('/accounts/:id/emails/batch', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<{ ids?: unknown; action?: unknown; folderId?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (!Array.isArray(body.ids) || body.ids.length === 0) {
    throw ApiError.badRequest('A non-empty list of message ids is required')
  }
  if (body.ids.length > EMAIL_BATCH_MAX_MESSAGES) {
    throw ApiError.badRequest(`At most ${EMAIL_BATCH_MAX_MESSAGES} messages can be changed at once`)
  }
  const ids: string[] = []
  for (const value of body.ids) {
    if (typeof value !== 'string' || !isValidId(value)) {
      throw ApiError.badRequest('Every message id must be valid')
    }
    if (!ids.includes(value)) ids.push(value)
  }
  const action = readBatchAction(body.action)
  const mailbox = emailMailbox(c.env, row.id)
  let folderId: string | undefined
  if (action === 'move') {
    if (typeof body.folderId !== 'string' || !body.folderId.trim()) {
      throw ApiError.badRequest('A target folder is required')
    }
    folderId = (await resolveFolder(mailbox, body.folderId)).id
  }
  const result = await mailbox.batchUpdate(ids, action, folderId)
  return c.json({ updated: result.updated, ...(result.undoToken ? { undoToken: result.undoToken } : {}) } satisfies EmailBatchResult)
})

emailRoutes.post('/accounts/:id/emails/undo', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const body = await readJson<{ tokens?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (!Array.isArray(body.tokens) || body.tokens.length === 0) {
    throw ApiError.badRequest('A non-empty list of undo tokens is required')
  }
  if (body.tokens.length > 100) {
    throw ApiError.badRequest('At most 100 undo tokens can be restored at once')
  }
  const tokens: string[] = []
  for (const value of body.tokens) {
    if (!isValidId(value)) throw ApiError.badRequest('Every undo token must be valid')
    if (!tokens.includes(value)) tokens.push(value)
  }
  const result = await emailMailbox(c.env, row.id).undoBatch(tokens)
  if (result.restored === 0) throw new ApiError(404, 'email_undo_not_found', 'The undo record is missing or expired')
  return c.json(result satisfies EmailUndoResult)
})

emailRoutes.get('/accounts/:id/trash', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const { page, limit } = pageParams(c)
  const rows = await mailbox.listTrash({ page, limit })
  const totalCount = await mailbox.countTrash()
  return c.json({ emails: rows.map((entry) => toSummary(entry as unknown as SummaryRow)), totalCount })
})

emailRoutes.delete('/accounts/:id/trash', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  if (booleanQuery(c.req.query('confirm'), 'confirm') !== true) {
    throw ApiError.badRequest('Emptying the trash requires confirm=true')
  }
  const ids = await emailMailbox(c.env, row.id).emptyTrash()
  const pending = await deleteEmailAttachmentsForMessages(c.env, c.get('userId'), ids)
  if (pending) console.warn('[inkstone] Email attachment cleanup is pending for an emptied trash')
  await removeRawMimes(c.env, c.get('userId'), row.id, ids, 'an emptied trash')
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/threads/:threadId', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const threadId = c.req.param('threadId') ?? ''
  if (!threadId) return c.json([])
  const rows = await emailMailbox(c.env, row.id).getThreadEmails(threadId)
  const attachments = await loadEmailAttachments(c.env.DB, c.get('userId'), rows.map((entry) => entry.id))
  return c.json(rows.map((entry) => toMessage(entry, attachments.get(entry.id) ?? [])))
})

emailRoutes.post('/accounts/:id/threads/:threadId/read', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const threadId = c.req.param('threadId') ?? ''
  if (threadId) await emailMailbox(c.env, row.id).markThreadRead(threadId)
  return c.body(null, 204)
})

emailRoutes.post('/accounts/:id/threads/:threadId/mute', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const threadId = c.req.param('threadId') ?? ''
  if (!threadId) throw messageNotFound()
  const body = await readJson<{ muted?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (typeof body.muted !== 'boolean') throw ApiError.badRequest('The muted flag must be a boolean')
  const updated = await emailMailbox(c.env, row.id).muteThread(threadId, body.muted)
  if (updated === 0) throw messageNotFound()
  return c.body(null, 204)
})

emailRoutes.get('/accounts/:id/search', async (c) => {
  const row = await requireAccount(c, c.req.param('id') ?? '')
  const mailbox = emailMailbox(c.env, row.id)
  const folderParam = c.req.query('folder')?.trim() ?? ''
  const folder = folderParam ? (await resolveFolder(mailbox, folderParam)).id : undefined
  const { page, limit } = pageParams(c)
  const timeZone = await accountTimeZone(c.env.DB, c.get('userId'))
  const excludeParam = c.req.query('exclude')
  if (excludeParam && excludeParam.length > 16000) throw ApiError.badRequest('The exclude search filter is too long')
  const exclude = excludeParam ? parseEmailSearchExclusions(excludeParam) : undefined
  if (excludeParam && !exclude) throw ApiError.badRequest('The exclude search filter is not supported')
  const options = {
    query: c.req.query('query')?.trim() || undefined,
    from: c.req.query('from')?.trim() || undefined,
    to: c.req.query('to')?.trim() || undefined,
    cc: c.req.query('cc')?.trim() || undefined,
    subject: c.req.query('subject')?.trim() || undefined,
    folder,
    tag: tagQuery(c),
    dateStart: dateQuery(c.req.query('date_start'), 'date_start', timeZone),
    dateEnd: dateQuery(c.req.query('date_end'), 'date_end', timeZone),
    isRead: booleanQuery(c.req.query('is_read'), 'is_read'),
    isStarred: booleanQuery(c.req.query('is_starred'), 'is_starred'),
    important: booleanQuery(c.req.query('is_important'), 'is_important'),
    muted: booleanQuery(c.req.query('is_muted'), 'is_muted'),
    focused: booleanQuery(c.req.query('is_focused'), 'is_focused'),
    followUp: booleanQuery(c.req.query('is_followup'), 'is_followup'),
    snoozed: booleanQuery(c.req.query('is_snoozed'), 'is_snoozed'),
    hasAttachment: booleanQuery(c.req.query('has_attachment'), 'has_attachment'),
    exclude,
    page,
    limit,
  }
  const rows = await mailbox.searchEmails(options)
  const totalCount = await mailbox.countSearchResults(options)
  return c.json({
    emails: rows.map((entry) => {
      const summary = toSummary(entry as unknown as SummaryRow)
      return { ...summary, folderName: (entry as unknown as SummaryRow).folder_name ?? null }
    }),
    totalCount,
  } satisfies EmailListResponse)
})
}
