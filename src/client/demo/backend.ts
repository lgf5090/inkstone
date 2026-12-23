import { Hono } from 'hono'
import { registerDemoNotesRoutes } from './demo-backend-notes'
import { APP_VERSION, LIMITS, mergeSettingsPatch } from '@shared/constants'
import { XGET_PLATFORMS } from '@shared/development/xget/catalog'
import { XGET_CONFIG_DEFAULTS } from '@shared/development/xget/constants'
import { utf8ByteLength } from '@shared/text-utils'
import { parseTemplateLibraryExport } from '@shared/note-templates'
import { parseQuickAddText } from '@shared/quickadd'
import { emptyLibrary, parseRssLibrary } from '@shared/rss/model'
import { applyLibraryPatch, parseRssPatch } from '@shared/rss/patch'
import { deriveTitle, extractWikiLinks } from '@shared/markdown-utils'
import type { BackupRun, BackupTarget, BackupTargetConfig, BackupTargetInput, BackupTargetPatchInput, CommunityTemplate, ImportResult, PublicNote, ShareInfo, SyncResponse } from '@shared/types'
import { readZip } from '@shared/zip'
import { DEMO_CREDENTIALS } from '../lib/runtime'
import { createDemoState, listFolders, listTags, newDemoId, summarize } from './state'
import { absoluteShare, apiError, attachmentReferenceCounts, browserFileUrl, createBackupTarget, createImportedNote, demoBackupConfig, demoBackupTargetError, demoMcpSettings, exportResponse, hasDemoBackupSecret, importBundle, inknoteDemoData, jsonBody, revokeAttachment, sessionInfo, siteInfo } from './demo-backend-support'
interface DemoBackend {
  fetch: (request: Request) => Promise<Response>
}

export function createDemoBackend(): DemoBackend {
  const state = createDemoState()
  const app = new Hono()

  app.use('/api/*', async (c, next) => {
    const path = c.req.path
    if (
      path === '/api/site' ||
      path === '/api/auth/session' ||
      path === '/api/auth/login' ||
      path.startsWith('/api/public/')
    ) {
      return next()
    }
    if (!state.authenticated) return apiError(401, 'unauthenticated', 'Please sign in first')
    return next()
  })

  app.get('/api/site', (c) => c.json(siteInfo(state)))
  app.get('/api/auth/session', (c) => c.json(sessionInfo(state)))
  app.post('/api/auth/login', async (c) => {
    const body = await jsonBody(c.req.raw)
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : ''
    const password = typeof body.password === 'string' ? body.password : ''
    if (username !== DEMO_CREDENTIALS.username || password !== state.password) {
      return apiError(401, 'invalid_credentials', 'Invalid username or password')
    }
    state.authenticated = true
    return c.json(sessionInfo(state))
  })
  app.post('/api/auth/register', () => apiError(403, 'registration_closed', 'Registration is closed'))
  app.post('/api/auth/logout', (c) => {
    state.authenticated = false
    return c.json({ ok: true as const })
  })
  app.get('/api/auth/totp/status', (c) => c.json({
    available: false,
    enabled: false,
    enabledAt: null,
    recoveryCodesRemaining: 0,
  }))
  app.post('/api/auth/password', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (body.currentPassword !== state.password) {
      return apiError(401, 'wrong_password', 'The current password is incorrect')
    }
    if (typeof body.newPassword !== 'string' || body.newPassword.length < 8) {
      return apiError(400, 'weak_password', 'The new password must contain at least 8 characters')
    }
    if (body.newPassword.length > LIMITS.passwordMaxLength) {
      return apiError(400, 'weak_password', 'The new password is too long')
    }
    state.password = body.newPassword
    return c.json({ ok: true as const })
  })
  app.put('/api/auth/profile', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 64) {
        return apiError(400, 'invalid_profile_name', 'Enter a valid display name')
      }
      state.user = { ...state.user, name: body.name.trim().replace(/\s+/g, ' ') }
    }
    if (body.avatarUrl !== undefined) {
      if (
        typeof body.avatarUrl !== 'string' ||
        !(
          body.avatarUrl === '' ||
          /^dicebear:[0-9a-f]{32}$/.test(body.avatarUrl) ||
          /^data:image\/(?:png|jpeg|webp);base64,/.test(body.avatarUrl)
        )
      ) {
        return apiError(400, 'invalid_avatar', 'Choose a generated avatar or upload an image')
      }
      state.user = { ...state.user, avatarUrl: body.avatarUrl }
    }
    state.cursor++
    return c.json(state.user)
  })
  app.put('/api/settings/registration', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (body.password !== state.password) {
      return apiError(401, 'wrong_password', 'The current password is incorrect')
    }
    state.registrationOpen = body.enabled === true
    return c.json({ ok: true as const, registrationOpen: state.registrationOpen })
  })

  app.get('/api/mcp', (c) => c.json(demoMcpSettings()))
  app.all('/api/mcp', () => apiError(403, 'forbidden', 'MCP is display-only in the demo'))
  app.all('/api/mcp/*', () => apiError(403, 'forbidden', 'MCP is display-only in the demo'))

  app.get('/api/development/xget/settings', (c) =>
    c.json({
      ok: true,
      data: {
        proxy_base_url: `${new URL(c.req.url).origin}/api/development/xget`,
        platform_count: XGET_PLATFORMS.length,
        has_proxy_token: false,
        can_manage: false,
        read_only: true,
        config: XGET_CONFIG_DEFAULTS,
      },
    }),
  )
  app.get('/api/development/xget/stats/summary', (c) =>
    c.json({
      ok: true,
      data: {
        total: 0,
        ok: 0,
        okRate: 0,
        today: 0,
        platformCount: 0,
        platforms: [],
        trend: [],
        trendByCategory: [],
        cache: { hits: 0, misses: 0, bypasses: 0, hitRate: 0 },
      },
    }),
  )
  app.all('/api/development/xget', () => apiError(403, 'xget_demo_readonly', 'Xget is display-only in the demo'))
  app.all('/api/development/xget/*', () => apiError(403, 'xget_demo_readonly', 'Xget is display-only in the demo'))

  registerDemoNotesRoutes(app, state)

  app.get('/api/sync', (c) => {
    const since = Number(c.req.query('since')) || 0
    const changed = since < state.cursor
    const response: SyncResponse = {
      cursor: state.cursor,
      full: changed,
      hasMore: false,
      nextKey: null,
      facetsFull: changed,
      settingsChanged: false,
      profileChanged: false,
      notes: changed ? [...state.notes.values()].map(summarize) : [],
      folders: changed ? listFolders(state) : [],
      tags: changed ? listTags(state) : [],
      deletions: [],
      serverTime: Date.now(),
    }
    return c.json(response)
  })

  app.post('/api/files/prune', (c) => {
    const references = attachmentReferenceCounts(state)
    let removed = 0
    let freedBytes = 0
    for (const [id, attachment] of state.attachments) {
      if ((references.get(id) ?? 0) > 0) continue
      revokeAttachment(attachment.meta.url)
      state.attachments.delete(id)
      removed++
      freedBytes += attachment.meta.size
    }
    return c.json({ removed, freedBytes })
  })
  app.get('/api/files', (c) => {
    const references = attachmentReferenceCounts(state)
    return c.json({
      files: [...state.attachments.values()].map((item) => ({
        ...item.meta,
        references: references.get(item.meta.id) ?? 0,
      })),
      nextCursor: null,
    })
  })
  app.post('/api/files', async (c) => {
    const form = await c.req.raw.formData()
    const file = form.get('file')
    if (!(file instanceof File)) return apiError(400, 'bad_request', 'Missing file')
    if (file.size > LIMITS.attachmentMaxBytes) {
      return apiError(413, 'payload_too_large', 'The file exceeds the 25 MB limit')
    }
    const usedBytes = [...state.attachments.values()]
      .reduce((total, attachment) => total + attachment.meta.size, 0)
    if (usedBytes + file.size > LIMITS.attachmentQuotaBytes) {
      return apiError(413, 'payload_too_large', 'The account attachment quota has been reached')
    }
    const rawNoteId = form.get('noteId')
    const noteId = typeof rawNoteId === 'string' && rawNoteId ? rawNoteId.slice(0, 128) : null
    if (noteId) {
      const note = state.notes.get(noteId)
      if (!note || note.deletedAt !== null) {
        return apiError(400, 'bad_request', 'The associated note does not exist')
      }
    }
    const id = newDemoId()
    const url = await browserFileUrl(file)
    const meta = {
      id,
      noteId,
      filename: file.name || 'file',
      mime: file.type || 'application/octet-stream',
      size: file.size,
      width: null,
      height: null,
      url,
      createdAt: Date.now(),
    }
    state.attachments.set(id, { meta, file })
    return c.json(meta, 201)
  })
  app.get('/api/files/:id', (c) => {
    const attachment = state.attachments.get(c.req.param('id'))
    return attachment
      ? new Response(attachment.file, { headers: { 'Content-Type': attachment.meta.mime } })
      : apiError(404, 'not_found', 'Attachment not found')
  })
  app.delete('/api/files/:id', (c) => {
    const attachment = state.attachments.get(c.req.param('id'))
    if (!attachment) return apiError(404, 'not_found', 'Attachment not found')
    revokeAttachment(attachment.meta.url)
    state.attachments.delete(attachment.meta.id)
    return c.json({ ok: true as const })
  })

  app.get('/api/settings', (c) => c.json(state.settings))
  app.put('/api/settings', async (c) => {
    state.settings = mergeSettingsPatch(state.settings, await jsonBody(c.req.raw))
    return c.json(state.settings)
  })
  app.get('/api/templates/community', (c) => {
    const limit = Math.min(
      LIMITS.communityTemplatesPageSizeMax,
      Math.max(1, Math.trunc(Number(c.req.query('limit')) || 50)),
    )
    const sorted = [...state.communityTemplates].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1))
    const page = sorted.slice(0, limit)
    const last = page[page.length - 1]
    return c.json({
      templates: page,
      hasMore: sorted.length > limit,
      nextCursor: sorted.length > limit && last ? `${last.createdAt}_${last.id}` : null,
    })
  })
  app.post('/api/templates/community', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (typeof body.name !== 'string' || !body.name.trim() || typeof body.content !== 'string' || !body.content.trim())
      return apiError(400, 'bad_request', 'name and content are required')
    if (utf8ByteLength(body.content) > LIMITS.communityTemplateContentMaxLength)
      return apiError(400, 'bad_request', `content must stay within ${LIMITS.communityTemplateContentMaxLength} bytes`)
    const id = typeof body.id === 'string' ? body.id : newDemoId()
    const existing = state.communityTemplates.find((item) => item.id === id)
    if (existing && existing.authorId !== state.user.id)
      return apiError(403, 'forbidden', 'Only the author can update a published template')
    if (!existing && state.communityTemplates.length >= LIMITS.communityTemplatesMaxPerUser)
      return apiError(403, 'forbidden', `This account has already published ${LIMITS.communityTemplatesMaxPerUser} templates`)
    const tags = Array.isArray(body.tags)
      ? body.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 8)
      : []
    const template: CommunityTemplate = {
      id,
      authorId: state.user.id,
      authorName: state.user.name || 'Inkstone',
      name: body.name.trim().slice(0, LIMITS.titleMaxLength),
      description: typeof body.description === 'string' ? body.description.slice(0, 240) : '',
      content: body.content,
      tags: tags.map((tag) => tag.trim().slice(0, 30)).filter(Boolean),
      category: typeof body.category === 'string' ? body.category.slice(0, 120) : '',
      uses: existing?.uses ?? 0,
      createdAt: existing?.createdAt ?? Date.now(),
    }
    const index = state.communityTemplates.findIndex((item) => item.id === id)
    if (index >= 0) state.communityTemplates[index] = template
    else state.communityTemplates.push(template)
    return c.json({ template })
  })
  app.post('/api/templates/community/:id/use', (c) => {
    const id = c.req.param('id')
    const existing = state.communityTemplates.find((item) => item.id === id)
    if (!existing) return apiError(404, 'not_found', 'Community template not found')
    if (existing.authorId !== state.user.id) existing.uses += 1
    return c.json({ uses: existing.uses })
  })
  app.delete('/api/templates/community/:id', (c) => {
    const id = c.req.param('id')
    const existing = state.communityTemplates.find((item) => item.id === id)
    if (!existing) return apiError(404, 'not_found', 'Community template not found')
    if (existing.authorId !== state.user.id)
      return apiError(403, 'forbidden', 'Only the author can unpublish a template')
    state.communityTemplates = state.communityTemplates.filter((item) => item.id !== id)
    return c.json({ ok: true as const })
  })
  app.get('/api/templates/library', (c) => c.json({
    savedAt: state.templateLibrary?.savedAt ?? 0,
    library: state.templateLibrary?.library ?? null,
  }))
  app.put('/api/templates/library', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (typeof body.library !== 'string')
      return apiError(400, 'bad_request', 'The template library must be sent as text')
    if (utf8ByteLength(body.library) > 1024 * 1024)
      return apiError(400, 'bad_request', 'The template library is too large')
    const parsed = parseTemplateLibraryExport(body.library)
    if (!parsed.data) return apiError(400, 'bad_request', 'The template library could not be read')
    if (parsed.dropped > 0 || parsed.truncated)
      return apiError(400, 'bad_request', 'The template library contains entries that cannot be stored')
    const savedAt = Date.now()
    state.templateLibrary = { savedAt, library: parsed.data }
    return c.json({ savedAt })
  })
  app.get('/api/quickadd/library', (c) => c.json({
    savedAt: state.quickadd?.savedAt ?? 0,
    library: state.quickadd?.library ?? null,
  }))
  app.put('/api/quickadd/library', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (typeof body.library !== 'string')
      return apiError(400, 'bad_request', 'The QuickAdd library must be sent as text')
    if (utf8ByteLength(body.library) > 1024 * 1024)
      return apiError(400, 'bad_request', 'The QuickAdd library is too large')
    const parsed = parseQuickAddText(body.library)
    if (!parsed.data) return apiError(400, 'bad_request', 'The QuickAdd library could not be read')
    if (parsed.dropped > 0 || parsed.truncated)
      return apiError(400, 'bad_request', 'The QuickAdd library contains entries that cannot be stored')
    const savedAt = Date.now()
    state.quickadd = { savedAt, library: parsed.data }
    return c.json({ savedAt })
  })
  app.get('/api/settings/stats', (c) => {
    const tags = listTags(state)
    const notes = [...state.notes.values()]
    return c.json({
      notes: notes.filter((note) => note.deletedAt === null).length,
      folders: state.folders.size,
      tags: tags.length,
      links: notes.reduce((total, note) => total + extractWikiLinks(note.content).length, 0),
      words: notes.reduce((total, note) => total + note.wordCount, 0),
      versions: [...state.versions.values()].reduce((total, versions) => total + versions.length, 0),
      attachments: state.attachments.size,
      attachmentBytes: [...state.attachments.values()].reduce((total, item) => total + item.meta.size, 0),
      trashed: notes.filter((note) => note.deletedAt !== null).length,
    })
  })

  app.get('/api/update', (c) => c.json({
    currentVersion: APP_VERSION,
    latestVersion: null,
    updateUrl: null,
    checkedAt: null,
    status: 'unavailable' as const,
  }))

  app.get('/api/share', (c) => c.json({
    shares: [...state.shares.values()]
      .flatMap((share) => {
        const note = state.notes.get(share.info.noteId)
        return note ? [{
          ...absoluteShare(share.info, c.req.url),
          noteTitle: note.title,
          deletedAt: note.deletedAt,
        }] : []
      })
      .sort((a, b) => b.createdAt - a.createdAt || b.slug.localeCompare(a.slug)),
  }))
  app.get('/api/share/:noteId', (c) => {
    const share = state.shares.get(c.req.param('noteId'))
    return c.json({ share: share ? absoluteShare(share.info, c.req.url) : null })
  })
  app.post('/api/share/:noteId', async (c) => {
    const noteId = c.req.param('noteId')
    const note = state.notes.get(noteId)
    if (!note || note.deletedAt !== null) return apiError(404, 'not_found', 'Note not found')
    const body = await jsonBody(c.req.raw)
    if (body.password !== undefined && body.password !== null && typeof body.password !== 'string') {
      return apiError(400, 'bad_request', 'password must be a string or null')
    }
    if (
      body.expiresIn !== undefined &&
      body.expiresIn !== null &&
      (typeof body.expiresIn !== 'number' || !Number.isFinite(body.expiresIn) || body.expiresIn < 0)
    ) {
      return apiError(400, 'bad_request', 'expiresIn must be a non-negative number or null')
    }
    const existing = state.shares.get(noteId)
    let expiresAt = existing?.info.expiresAt ?? null
    if (body.expiresIn !== undefined) {
      expiresAt = typeof body.expiresIn === 'number' && Number.isFinite(body.expiresIn) && body.expiresIn > 0
        ? Date.now() + Math.min(body.expiresIn, 365 * 24 * 60 * 60 * 1000)
        : null
    }
    if (typeof body.password === 'string' && body.password.length > LIMITS.passwordMaxLength) {
      return apiError(400, 'bad_request', `The access password must not exceed ${LIMITS.passwordMaxLength} characters`)
    }
    if (typeof body.password === 'string' && body.password.length > 0 && body.password.length < 4) {
      return apiError(400, 'bad_request', 'The access password must be at least 4 characters')
    }
    const password = body.password === null || typeof body.password === 'string'
      ? body.password || null
      : existing?.password ?? null
    const info: ShareInfo = {
      slug: existing?.info.slug ?? `demo-${noteId}`,
      noteId,
      url: '',
      hasPassword: Boolean(password),
      expiresAt,
      views: existing?.info.views ?? 0,
      createdAt: existing?.info.createdAt ?? Date.now(),
      isEnabled: existing?.info.isEnabled ?? true,
      lastViewedAt: existing?.info.lastViewedAt ?? null,
      folderId: existing?.info.folderId ?? null,
      tags: existing?.info.tags ?? [],
    }
    state.shares.set(noteId, { info, password })
    return c.json({ share: absoluteShare(info, c.req.url) })
  })
  app.delete('/api/share/:noteId', (c) => {
    state.shares.delete(c.req.param('noteId'))
    return c.json({ ok: true as const })
  })
  app.post('/api/public/:slug', async (c) => {
    const share = [...state.shares.values()].find((item) => item.info.slug === c.req.param('slug'))
    if (!share || (share.info.expiresAt !== null && share.info.expiresAt <= Date.now())) {
      return apiError(404, 'not_found', 'Shared note not found')
    }
    const body = await jsonBody(c.req.raw)
    if (share.password && body.password !== share.password) {
      return apiError(401, 'unauthenticated', 'Enter the share password')
    }
    const note = state.notes.get(share.info.noteId)
    if (!note || note.deletedAt !== null) return apiError(404, 'not_found', 'Shared note not found')
    share.info = { ...share.info, views: share.info.views + 1 }
    const response: PublicNote = {
      title: note.title,
      content: note.content,
      updatedAt: note.updatedAt,
      createdAt: note.createdAt,
      author: { name: state.user.name, avatarUrl: state.user.avatarUrl },
      site: { name: 'Inkstone Demo' },
      share: { slug: share.info.slug },
    }
    return c.json(response)
  })

  app.get('/api/backup/targets', (c) => c.json({ targets: [...state.backupTargets.values()] }))
  app.post('/api/backup/targets', async (c) => {
    if (state.backupTargets.size >= LIMITS.backupTargetsMax) {
      return apiError(409, 'conflict', `Each account can configure at most ${LIMITS.backupTargetsMax} backup targets`)
    }
    const input = await jsonBody(c.req.raw) as unknown as BackupTargetInput
    const invalid = demoBackupTargetError(input, true)
    if (invalid) return apiError(400, 'bad_request', invalid)
    const target = createBackupTarget(input)
    state.backupTargets.set(target.id, target)
    return c.json(target, 201)
  })
  app.patch('/api/backup/targets/:id', async (c) => {
    const current = state.backupTargets.get(c.req.param('id'))
    if (!current) return apiError(404, 'not_found', 'Backup target not found')
    const input = await jsonBody(c.req.raw) as unknown as BackupTargetPatchInput
    if (
      input.expectedUpdatedAt !== undefined &&
      (!Number.isSafeInteger(input.expectedUpdatedAt) || input.expectedUpdatedAt < 0)
    ) {
      return apiError(400, 'bad_request', 'expectedUpdatedAt must be a non-negative integer')
    }
    if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current.updatedAt) {
      return apiError(409, 'conflict', 'The backup target changed elsewhere. Refresh and try again')
    }
    const changedType = input.type !== undefined && input.type !== current.type
    const mergedInput: BackupTargetInput = {
      type: input.type ?? current.type,
      name: input.name ?? current.name,
      enabled: input.enabled ?? current.enabled,
      config: input.config
        ? ({ ...current.config, ...input.config } as BackupTargetConfig)
        : current.config,
      secret: input.secret,
    }
    const invalid = demoBackupTargetError(mergedInput, changedType)
    if (invalid) return apiError(400, 'bad_request', invalid)
    const updated: BackupTarget = {
      ...current,
      type: mergedInput.type,
      name: mergedInput.name.trim(),
      enabled: mergedInput.enabled ?? true,
      config: demoBackupConfig(mergedInput),
      hasSecret: current.hasSecret || hasDemoBackupSecret(mergedInput.type, input.secret),
      updatedAt: Math.max(Date.now(), current.updatedAt + 1),
    }
    state.backupTargets.set(updated.id, updated)
    return c.json(updated)
  })
  app.delete('/api/backup/targets/:id', (c) => {
    if (!state.backupTargets.delete(c.req.param('id'))) {
      return apiError(404, 'not_found', 'Backup target not found')
    }
    return c.json({ ok: true as const })
  })
  app.post('/api/backup/test', async (c) => {
    const input = await jsonBody(c.req.raw) as unknown as BackupTargetInput
    const invalid = demoBackupTargetError(input, true)
    return invalid
      ? apiError(400, 'bad_request', invalid)
      : c.json({ ok: true, message: 'Demo connection succeeded', latencyMs: 24 })
  })
  app.post('/api/backup/targets/:id/test', async (c) => {
    const current = state.backupTargets.get(c.req.param('id'))
    if (!current) return apiError(404, 'not_found', 'Backup target not found')
    const input = await jsonBody(c.req.raw) as unknown as BackupTargetPatchInput
    const changedType = input.type !== undefined && input.type !== current.type
    const mergedInput: BackupTargetInput = {
      type: input.type ?? current.type,
      name: input.name ?? current.name,
      enabled: input.enabled ?? current.enabled,
      config: input.config
        ? ({ ...current.config, ...input.config } as BackupTargetConfig)
        : current.config,
      secret: input.secret,
    }
    const invalid = demoBackupTargetError(mergedInput, changedType || !current.hasSecret)
    return invalid
      ? apiError(400, 'bad_request', invalid)
      : c.json({ ok: true, message: 'Demo connection succeeded', latencyMs: 18 })
  })
  app.post('/api/backup/run', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (
      body.targetIds !== undefined &&
      (!Array.isArray(body.targetIds) ||
        body.targetIds.some((id) => typeof id !== 'string' || !/^[0-9a-hjkmnp-tv-z]{26}$/.test(id)))
    ) {
      return apiError(400, 'bad_request', 'targetIds must be an array of valid backup target IDs')
    }
    const selected = Array.isArray(body.targetIds)
      ? body.targetIds as string[]
      : [...state.backupTargets.keys()]
    const targets = [...new Set(selected)]
      .map((id) => state.backupTargets.get(id))
      .filter((item): item is BackupTarget => Boolean(item?.enabled))
    const startedAt = Date.now()
    const results = targets.map((target) => ({
      targetId: target.id,
      targetName: target.name,
      targetType: target.type,
      ok: true,
      files: state.notes.size + state.attachments.size,
      bytes: [...state.notes.values()].reduce((total, note) => total + note.content.length, 0),
      ms: 40,
      error: null,
    }))
    const run: BackupRun = {
      id: newDemoId(),
      trigger: 'manual' as const,
      status: targets.length ? 'success' : 'failed',
      startedAt,
      finishedAt: Date.now(),
      noteCount: targets.length ? state.notes.size : 0,
      fileCount: results.reduce((total, result) => total + result.files, 0),
      bytes: results.reduce((total, result) => total + result.bytes, 0),
      results,
    }
    state.backupRuns.unshift(run)
    state.backupRuns.splice(LIMITS.backupRunsKept)
    return c.json(run)
  })
  app.get('/api/backup/runs', (c) => c.json({ runs: state.backupRuns }))

  app.get('/api/export', (c) => exportResponse(state, c.req.query('format') === 'json' ? 'json' : 'zip'))
  app.post('/api/import', async (c) => {
    const form = await c.req.raw.formData()
    const files = form.getAll('file').filter((value): value is File => value instanceof File)
    if (files.length > LIMITS.importFilesMax) {
      return apiError(413, 'payload_too_large', `The import cannot contain more than ${LIMITS.importFilesMax} files`)
    }
    if (files.reduce((total, file) => total + file.size, 0) > LIMITS.importUploadMaxBytes) {
      return apiError(413, 'payload_too_large', 'The import upload cannot exceed 64 MB')
    }
    const result: ImportResult = {
      createdNotes: 0,
      updatedNotes: 0,
      skippedNotes: 0,
      createdFolders: 0,
      createdAttachments: 0,
      skippedAttachments: 0,
      warnings: [],
    }
    for (const value of files) {
      try {
        if (value.name.toLowerCase().endsWith('.zip')) {
          const entries = await readZip(new Uint8Array(await value.arrayBuffer()), {
            maxEntries: LIMITS.importArchiveEntriesMax,
            maxEntryBytes: LIMITS.importArchiveExpandedMaxBytes,
            maxTotalBytes: LIMITS.importArchiveExpandedMaxBytes,
          })
          const bundleEntry = entries.find((entry) => entry.path.endsWith('inkstone-export.json'))
          if (!bundleEntry) throw new Error('The ZIP does not contain an Inkstone export')
          await importBundle(
            state,
            JSON.parse(new TextDecoder().decode(bundleEntry.data)),
            result,
            new Map(entries.map((entry) => [entry.path.toLocaleLowerCase(), entry.data])),
          )
        } else if (value.name.toLowerCase().endsWith('.json')) {
          if (value.size > LIMITS.importBundleMaxBytes) {
            throw new Error('The export file cannot exceed 32 MB')
          }
          await importBundle(state, JSON.parse(await value.text()), result)
        } else {
          if (value.size > LIMITS.contentMaxBytes) {
            throw new Error(`A note file cannot exceed ${LIMITS.contentMaxBytes / 1_000_000} MB`)
          }
          const content = await value.text()
          createImportedNote(state, content, deriveTitle(content), null)
          result.createdNotes++
        }
      } catch (error) {
        result.warnings.push(`${value.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    state.cursor++
    return c.json(result)
  })

  // The demo has no Worker behind it, so nothing here can reach another website: the library is
  // kept for the length of the visit, and a feed read says so plainly rather than pretending.
  let rssLibrary: unknown = null
  let rssSavedAt = 0
  app.get('/api/rss/library', (c) => c.json({ savedAt: rssSavedAt, library: rssLibrary }))
  app.put('/api/rss/library', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (typeof body.library !== 'string') return apiError(400, 'bad_request', 'The RSS library must be sent as text')
    let parsed: unknown
    try {
      parsed = JSON.parse(body.library)
    } catch {
      return apiError(400, 'bad_request', 'The RSS library could not be read')
    }
    const { data } = parseRssLibrary(parsed)
    if (!data) return apiError(400, 'bad_request', 'The RSS library could not be read')
    rssLibrary = data
    rssSavedAt = Date.now()
    return c.json({ savedAt: rssSavedAt })
  })
  app.post('/api/rss/patch', async (c) => {
    const body = await jsonBody(c.req.raw)
    const patch = parseRssPatch(body.patch)
    if (!patch) return apiError(400, 'bad_request', 'The change set could not be read')
    const base = parseRssLibrary(rssLibrary).data ?? emptyLibrary()
    const { data } = parseRssLibrary(applyLibraryPatch(base, patch))
    if (!data) return apiError(400, 'bad_request', 'The change set could not be read')
    rssLibrary = data
    rssSavedAt = Date.now()
    return c.json({ savedAt: rssSavedAt, rows: 0 })
  })
  app.post('/api/rss/fetch', () => apiError(400, 'bad_request', 'The demo cannot reach other websites'))
  app.get('/api/rss/relay', () => apiError(400, 'bad_request', 'The demo cannot reach other websites'))
  // The template proxy answers the same refusal shape as the real route, so a template cannot tell the two
  // deployments apart except by the reason: `{ error: { code, message } }` with a Templater code, 403.
  app.post('/api/templater/fetch', () => apiError(403, 'web-blocked', 'The demo cannot reach other websites'))

  // Inknote is read-only in the demo: one seeded notebook with two drawn pages, the same refusal on
  // every write, and no assets, recordings or snapshots to serve.
  const inknote = inknoteDemoData()
  app.get('/api/inknote/library', (c) => c.json({
    subjects: inknote.subjects,
    notebooks: inknote.notebooks,
    notes: inknote.notes.map(({ note }) => note),
    settings: inknote.settings,
    templates: [],
    counts: { subjects: inknote.subjects.length, notebooks: inknote.notebooks.length, notes: inknote.notes.length },
  }))
  app.get('/api/inknote/trash', (c) => c.json({ notes: [] }))
  app.get('/api/inknote/settings', (c) => c.json({ config: inknote.settings, updatedAt: 1 }))
  app.get('/api/inknote/templates', (c) => c.json({ templates: [] }))
  app.get('/api/inknote/usage', (c) => c.json({ notes: 1, pages: 2, assets: 0, assetsBytes: 0, snapshotsBytes: 0, quotaBytes: 5 * 1024 * 1024 * 1024 }))
  app.get('/api/inknote/recordings', (c) => c.json({ recordings: [] }))
  app.get('/api/inknote/snapshots', (c) => c.json({ snapshots: [] }))
  app.get('/api/inknote/search', (c) => {
    const q = (c.req.query('q') ?? '').trim().toLowerCase()
    const results = q ? inknote.notes.flatMap(({ note, pages }) => pages.flatMap((page, pageIndex) => page.content.texts
      .filter((item) => item.text.toLowerCase().includes(q) || note.title.toLowerCase().includes(q))
      .slice(0, 1)
      .map((item) => ({
        noteId: note.id,
        title: note.title,
        notebookId: note.notebookId,
        notebookName: inknote.notebooks[0]!.name,
        subjectName: inknote.subjects[0]!.name,
        pageIndex,
        snippet: item.text.slice(0, 80),
        titleMatch: note.title.toLowerCase().includes(q),
      })))) : []
    return c.json({ results, total: results.length })
  })
  app.get('/api/inknote/notes/:id', (c) => {
    const entry = inknote.notes.find(({ note }) => note.id === c.req.param('id'))
    if (!entry) return apiError(404, 'not_found', 'Note not found')
    return c.json(c.req.query('content') === 'none' ? { note: entry.note, pages: [] } : { note: entry.note, pages: entry.pages })
  })
  for (const method of ['post', 'put', 'patch', 'delete'] as const) {
    app[method]('/api/inknote/*', () => apiError(403, 'forbidden', 'The demo is read-only'))
  }

  app.all('/api/*', () => apiError(404, 'not_found', 'Demo endpoint not found'))

  return { fetch: (request) => Promise.resolve(app.fetch(request)) }
}

