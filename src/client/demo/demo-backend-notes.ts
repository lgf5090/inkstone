/** Demo backend routes for notes, folders, tags, search, and graph. */
import { Hono } from 'hono'
import { LIMITS } from '@shared/constants'
import { duplicateNoteTitle, utf8ByteLength } from '@shared/text-utils'
import { organizerColorOrNull } from '@shared/organizer-colors'
import { applyTagNodes } from '@shared/graph-tag-nodes'
import { matchesNoteDate, parseQueryBranches } from '@shared/search-query'
import { indexNoteProperties } from '@shared/note-properties'
import { tagKey } from '@shared/markdown-utils'
import { deriveExcerpt, extractWikiLinks, foldIndexOf, isUsableTagName, linkFirstMention, mentionContext, normalizeLinkKey, notesCarryAnyTag, notesCarryEveryTag, replaceTagInContent, tagNamesEqual, trimFrontMatterLead, wikiNoteTarget } from '@shared/markdown-utils'
import type { Folder, GraphResponse, Note, SearchResponse } from '@shared/types'
import { listFolders, listTags, newDemoId, refreshNote, summarize, type DemoState } from './state'
import { apiError, availableDemoFolderName, demoFolderDepth, demoFolderHeight, demoFolderSiblings, findVersion, folderDescendants, jsonBody, promoteDemoFolderChildren, purgeNote, saveVersion } from './demo-backend-support'

export function registerDemoNotesRoutes(app: Hono, state: DemoState): void {
  app.get('/api/notes', (c) => {
    const query = c.req.query()
    let notes = [...state.notes.values()]
    const view = query.view ?? 'all'
    if (view === 'trash') notes = notes.filter((note) => note.deletedAt !== null)
    else {
      notes = notes.filter((note) => note.deletedAt === null)
      if (view === 'starred') notes = notes.filter((note) => note.isStarred)
      if (view === 'pinned') notes = notes.filter((note) => note.isPinned)
      if (view === 'unfiled') notes = notes.filter((note) => note.folderId === null)
      if (view === 'archived') notes = notes.filter((note) => note.isArchived)
      if (view === 'folder') notes = notes.filter((note) => note.folderId === query.folderId)
      if (view === 'tag') {
        const scopes = c.req.queries('tag') ?? []
        notes = notes.filter((note) => notesCarryEveryTag(note.tags, scopes))
      }
      const excluded = [...new Set(c.req.queries('excludeTag') ?? [])]
        .map((value) => value.trim())
        .filter(Boolean)
        .slice(0, LIMITS.tagFilterMax)
      if (excluded.length)
        notes = notes.filter((note) => !notesCarryAnyTag(note.tags, excluded))
      if (view === 'untagged') notes = notes.filter((note) => note.tags.length === 0)
      if (view === 'all' || view === 'recent') notes = notes.filter((note) => !note.isArchived)
    }
    const sort = query.sort ?? 'updated'
    const direction = query.order === 'asc' ? 1 : -1
    notes.sort((left, right) => {
      const compared = sort === 'title'
        ? left.title.localeCompare(right.title)
        : sort === 'created'
          ? left.createdAt - right.createdAt
          : left.updatedAt - right.updatedAt
      return compared * direction
    })
    const limit = Math.max(1, Math.min(500, Number(query.limit) || 100))
    return c.json({ notes: notes.slice(0, limit).map(summarize), nextCursor: null, total: notes.length })
  })
  app.post('/api/notes', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (body.id !== undefined && (typeof body.id !== 'string' || !/^[0-9a-hjkmnp-tv-z]{26}$/.test(body.id))) {
      return apiError(400, 'bad_request', 'id must be a valid note id')
    }
    const requestedId = typeof body.id === 'string' ? body.id : newDemoId()
    const existing = state.notes.get(requestedId)
    if (existing) return c.json(existing)
    const content = typeof body.content === 'string' ? body.content : ''
    if (utf8ByteLength(content) > LIMITS.contentMaxBytes) {
      return apiError(413, 'payload_too_large', `Note content exceeds the ${LIMITS.contentMaxBytes / 1_000_000} MB limit`)
    }
    const now = Date.now()
    const base: Note = {
      id: requestedId,
      title: '',
      excerpt: '',
      content: '',
      isEncrypted: false,
      folderId: typeof body.folderId === 'string' && state.folders.has(body.folderId) ? body.folderId : null,
      tags: [],
      isPinned: false,
      isStarred: body.isStarred === true,
      isArchived: false,
      wordCount: 0,
      charCount: 0,
      rev: 1,
      position: now,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    }
    const created = refreshNote(base, content, typeof body.title === 'string' ? body.title : undefined)
    state.notes.set(created.id, created)
    state.cursor++
    return c.json(created, 201)
  })
  app.post('/api/notes/trash/empty', (c) => {
    const ids = [...state.notes.values()].filter((note) => note.deletedAt !== null).map((note) => note.id)
    for (const id of ids) purgeNote(state, id)
    return c.json({ purged: ids.length, hasMore: false, cursor: null })
  })
  app.get('/api/notes/:id/versions', (c) => {
    const versions = state.versions.get(c.req.param('id')) ?? []
    return c.json({ versions: versions.map(({ content: _content, ...meta }) => meta) })
  })
  app.get('/api/notes/:id/versions/:versionId', (c) => {
    const version = findVersion(state, c.req.param('id'), c.req.param('versionId'))
    return version ? c.json(version) : apiError(404, 'not_found', 'Version not found')
  })
  app.delete('/api/notes/:id/versions/:versionId', (c) => {
    const id = c.req.param('id')
    const versionId = c.req.param('versionId')
    const versions = state.versions.get(id) ?? []
    const remaining = versions.filter((version) => version.id !== versionId)
    if (remaining.length === versions.length) return apiError(404, 'not_found', 'Version not found')
    state.versions.set(id, remaining)
    return c.json({ ok: true })
  })
  app.post('/api/notes/:id/versions/:versionId/restore', (c) => {
    const id = c.req.param('id')
    const current = state.notes.get(id)
    const version = findVersion(state, id, c.req.param('versionId'))
    if (!current || !version) return apiError(404, 'not_found', 'Version not found')
    saveVersion(state, current)
    const restored = refreshNote(
      { ...current, rev: current.rev + 1, updatedAt: Date.now() },
      version.content,
      version.title,
    )
    state.notes.set(id, restored)
    state.cursor++
    return c.json(restored)
  })
  app.get('/api/notes/:id/backlinks', (c) => {
    const target = state.notes.get(c.req.param('id'))
    if (!target) return apiError(404, 'not_found', 'Note not found')
    const key = normalizeLinkKey(target.title)
    const others = [...state.notes.values()].filter((note) => note.id !== target.id && !note.deletedAt)
    const linked = others.filter((note) => extractWikiLinks(note.content).some((link) => link.key === key))
    const title = target.title.trim()
    // Same rule the worker applies: a mention has to be in the body (not the front matter)
    // and case is folded the length-preserving way, so demo and a deployed site list the
    // same notes for an accented or Greek title.
    const unlinked = Array.from(title).length < LIMITS.mentionMinChars
      ? []
      : others.filter((note) => !linked.includes(note) && foldIndexOf(trimFrontMatterLead(note.content), title) >= 0)
    const shape = (note: Note) => ({ id: note.id, title: note.title, context: mentionContext(note.content, title) })
    return c.json({
      backlinks: linked.slice(0, 50).map(shape),
      unlinked: unlinked.slice(0, LIMITS.mentionLimit).map(shape),
    })
  })
  app.post('/api/notes/:id/link-mention', async (c) => {
    const target = state.notes.get(c.req.param('id'))
    if (!target || target.deletedAt) return apiError(404, 'not_found', 'Note not found')
    const body = await jsonBody(c.req.raw)
    if (typeof body.sourceNoteId !== 'string' || !/^[0-9a-hjkmnp-tv-z]{26}$/.test(body.sourceNoteId)) {
      return apiError(400, 'bad_request', 'sourceNoteId must be a valid note id')
    }
    const source = state.notes.get(body.sourceNoteId)
    if (!source) return apiError(404, 'not_found', 'Note not found')
    if (source.deletedAt) return apiError(404, 'not_found', 'Note not found')
    const content = linkFirstMention(source.content, target.title)
    if (content === source.content) return c.json({ status: 'no-mention' })
    saveVersion(state, source)
    const linked = refreshNote({ ...source, rev: source.rev + 1, updatedAt: Date.now() }, content)
    state.notes.set(source.id, linked)
    state.cursor++
    return c.json({ status: 'linked', note: linked })
  })
  app.post('/api/notes/:id/restore', (c) => {
    const note = state.notes.get(c.req.param('id'))
    if (!note) return apiError(404, 'not_found', 'Note not found')
    const restored = { ...note, deletedAt: null, updatedAt: Date.now(), rev: note.rev + 1 }
    state.notes.set(note.id, restored)
    state.cursor++
    return c.json(restored)
  })
  app.post('/api/notes/:id/duplicate', async (c) => {
    const source = state.notes.get(c.req.param('id'))
    if (!source) return apiError(404, 'not_found', 'Note not found')
    const body = await jsonBody(c.req.raw)
    if (body.id !== undefined && (typeof body.id !== 'string' || !/^[0-9a-hjkmnp-tv-z]{26}$/.test(body.id))) {
      return apiError(400, 'bad_request', 'id must be a valid note id')
    }
    const id = typeof body.id === 'string' ? body.id : newDemoId()
    const existing = state.notes.get(id)
    if (existing) return c.json(existing)
    const now = Date.now()
    const copy = refreshNote(
      {
        ...source,
        id,
        rev: 1,
        createdAt: now,
        updatedAt: now,
        position: now,
        deletedAt: null,
      },
      source.content,
      duplicateNoteTitle(source.title, LIMITS.titleMaxLength),
    )
    state.notes.set(copy.id, copy)
    state.cursor++
    return c.json(copy, 201)
  })
  app.delete('/api/notes/:id/purge', (c) => {
    const id = c.req.param('id')
    if (!state.notes.has(id)) return apiError(404, 'not_found', 'Note not found')
    purgeNote(state, id)
    return c.json({ ok: true as const, cursor: state.cursor })
  })
  app.get('/api/notes/:id', (c) => {
    const note = state.notes.get(c.req.param('id'))
    return note ? c.json(note) : apiError(404, 'not_found', 'Note not found')
  })
  app.patch('/api/notes/:id', async (c) => {
    const id = c.req.param('id')
    const note = state.notes.get(id)
    if (!note) return apiError(404, 'not_found', 'Note not found')
    const body = await jsonBody(c.req.raw)
    if (body.rev !== note.rev) {
      return apiError(409, 'conflict', 'The note changed on another device', { server: note })
    }
    const nextContent = typeof body.content === 'string' ? body.content : note.content
    if (utf8ByteLength(nextContent) > LIMITS.contentMaxBytes) {
      return apiError(413, 'payload_too_large', `Note content exceeds the ${LIMITS.contentMaxBytes / 1_000_000} MB limit`)
    }
    if (typeof body.content === 'string' || typeof body.title === 'string') saveVersion(state, note)
    let updated = refreshNote(
      {
        ...note,
        folderId: body.folderId === null
          ? null
          : typeof body.folderId === 'string' && state.folders.has(body.folderId)
            ? body.folderId
            : note.folderId,
        isPinned: typeof body.isPinned === 'boolean' ? body.isPinned : note.isPinned,
        isStarred: typeof body.isStarred === 'boolean' ? body.isStarred : note.isStarred,
        isArchived: typeof body.isArchived === 'boolean' ? body.isArchived : note.isArchived,
        rev: note.rev + 1,
        updatedAt: Date.now(),
      },
      nextContent,
      typeof body.title === 'string' ? body.title : undefined,
    )
    state.notes.set(id, updated)
    state.cursor++
    return c.json(updated)
  })
  app.delete('/api/notes/:id', (c) => {
    const note = state.notes.get(c.req.param('id'))
    if (!note) return apiError(404, 'not_found', 'Note not found')
    const removed = { ...note, deletedAt: Date.now(), updatedAt: Date.now(), rev: note.rev + 1 }
    state.notes.set(note.id, removed)
    state.cursor++
    return c.json(removed)
  })

  app.get('/api/folders', (c) => c.json({ folders: listFolders(state) }))
  app.post('/api/folders', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (body.id !== undefined && (typeof body.id !== 'string' || !/^[0-9a-hjkmnp-tv-z]{26}$/.test(body.id))) {
      return apiError(400, 'bad_request', 'id must be a valid folder id')
    }
    const requestedId = typeof body.id === 'string' ? body.id : null
    const existing = requestedId ? state.folders.get(requestedId) : null
    if (existing) return c.json(existing)
    const parentId = body.parentId === null || body.parentId === undefined
      ? null
      : typeof body.parentId === 'string' && state.folders.has(body.parentId)
        ? body.parentId
        : undefined
    if (parentId === undefined) return apiError(400, 'bad_request', 'The parent folder does not exist')
    if (parentId && demoFolderDepth(state, parentId) >= LIMITS.folderDepthMax) {
      return apiError(400, 'bad_request', `Folder depth cannot exceed ${LIMITS.folderDepthMax} levels`)
    }
    const now = Date.now()
    const siblings = demoFolderSiblings(state, parentId)
    const requestedName = typeof body.name === 'string' ? body.name.trim() : ''
    if (requestedName.length > LIMITS.folderNameMaxLength) {
      return apiError(400, 'bad_request', 'Folder name is too long')
    }
    const name = requestedName || availableDemoFolderName(siblings, 'New folder')
    if (siblings.some((folder) => folder.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      return apiError(409, 'conflict', 'A sibling already uses this name')
    }
    const folder: Folder = {
      id: requestedId ?? newDemoId(),
      parentId,
      name,
      icon: typeof body.icon === 'string' ? body.icon : null,
      color: organizerColorOrNull(body.color),
      position: (siblings.at(-1)?.position ?? 0) + 1000,
      createdAt: now,
      updatedAt: now,
      noteCount: 0,
    }
    state.folders.set(folder.id, folder)
    state.cursor++
    return c.json(folder, 201)
  })
  app.patch('/api/folders/:id', async (c) => {
    const current = state.folders.get(c.req.param('id'))
    if (!current) return apiError(404, 'not_found', 'Folder not found')
    const body = await jsonBody(c.req.raw)
    if ('beforeId' in body && !('parentId' in body)) {
      return apiError(400, 'bad_request', 'parentId is required when reordering a folder')
    }
    const parentId = body.parentId === undefined
      ? current.parentId
      : body.parentId === null
        ? null
        : typeof body.parentId === 'string' && state.folders.has(body.parentId)
          ? body.parentId
          : undefined
    if (parentId === undefined) return apiError(400, 'bad_request', 'The parent folder does not exist')
    if (parentId === current.id || folderDescendants(state, current.id).has(parentId ?? '')) {
      return apiError(400, 'bad_request', 'A folder cannot be moved into its own descendant')
    }
    if ((parentId ? demoFolderDepth(state, parentId) : 0) + demoFolderHeight(state, current.id) > LIMITS.folderDepthMax) {
      return apiError(400, 'bad_request', `Folder depth cannot exceed ${LIMITS.folderDepthMax} levels`)
    }
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : current.name
    if (name.length > LIMITS.folderNameMaxLength) {
      return apiError(400, 'bad_request', 'Folder name is too long')
    }
    if (demoFolderSiblings(state, parentId, current.id).some(
      (folder) => folder.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    )) return apiError(409, 'conflict', 'A sibling already uses this name')
    const updated: Folder = {
      ...current,
      name,
      parentId,
      icon: body.icon === null || typeof body.icon === 'string' ? body.icon : current.icon,
      color: 'color' in body ? organizerColorOrNull(body.color) : current.color,
      updatedAt: Date.now(),
    }
    const shouldPlace = 'beforeId' in body || parentId !== current.parentId
    if (shouldPlace) {
      const siblings = demoFolderSiblings(state, parentId, current.id)
      const beforeId = body.beforeId === null || body.beforeId === undefined
        ? null
        : typeof body.beforeId === 'string'
          ? body.beforeId
          : undefined
      if (beforeId === undefined || beforeId === current.id) {
        return apiError(400, 'bad_request', 'The target folder is invalid')
      }
      const index = beforeId === null ? siblings.length : siblings.findIndex((folder) => folder.id === beforeId)
      if (index < 0) return apiError(400, 'bad_request', 'The target folder is not in the destination')
      siblings.splice(index, 0, updated)
      siblings.forEach((folder, orderIndex) => {
        state.folders.set(folder.id, {
          ...folder,
          parentId,
          position: (orderIndex + 1) * 1000,
          updatedAt: folder.id === updated.id ? updated.updatedAt : folder.updatedAt,
        })
      })
    } else {
      state.folders.set(updated.id, updated)
    }
    state.cursor++
    return c.json(state.folders.get(updated.id)!)
  })
  app.delete('/api/folders/:id', (c) => {
    const root = state.folders.get(c.req.param('id'))
    if (!root) return apiError(404, 'not_found', 'Folder not found')
    const strategy = c.req.query('strategy') === 'delete' ? 'delete' : 'move-up'
    const descendants = folderDescendants(state, root.id)
    if (strategy === 'delete') {
      const now = Date.now()
      for (const note of state.notes.values()) {
        if (descendants.has(note.folderId ?? '')) {
          state.notes.set(note.id, { ...note, folderId: null, deletedAt: now, updatedAt: now, rev: note.rev + 1 })
        }
      }
      for (const id of descendants) state.folders.delete(id)
    } else {
      promoteDemoFolderChildren(state, root)
      for (const note of state.notes.values()) {
        if (note.folderId === root.id) state.notes.set(note.id, { ...note, folderId: root.parentId })
      }
      state.folders.delete(root.id)
    }
    state.cursor++
    return c.json({ ok: true as const })
  })

  app.get('/api/tags', (c) => c.json({ tags: listTags(state) }))
  app.post('/api/tags', async (c) => {
    const body = await jsonBody(c.req.raw)
    if (body.id !== undefined && (typeof body.id !== 'string' || !/^[0-9a-hjkmnp-tv-z]{26}$/.test(body.id))) {
      return apiError(400, 'bad_request', 'id must be a valid tag id')
    }
    const requestedId = typeof body.id === 'string' ? body.id : null
    const existingById = requestedId ? listTags(state).find((tag) => tag.id === requestedId) : null
    if (existingById) return c.json(existingById)
    const name = typeof body.name === 'string' ? body.name.trim().replace(/^#+/, '') : ''
    if (!name || !isUsableTagName(name) || name.length > LIMITS.tagNameMaxLength) {
      return apiError(400, 'bad_request', 'Tag name is invalid')
    }
    const existing = listTags(state).find((tag) => tagNamesEqual(tag.name, name))
    if (existing) return apiError(409, 'conflict', 'A tag with this name already exists')
    const id = requestedId ?? newDemoId()
    state.tagIds.set(name, id)
    state.tagColors.set(name, body.color === null || typeof body.color === 'string' ? body.color : null)
    state.cursor++
    return c.json(listTags(state).find((tag) => tag.id === id)!, 201)
  })
  app.patch('/api/tags/:id', async (c) => {
    const current = listTags(state).find((tag) => tag.id === c.req.param('id'))
    if (!current) return apiError(404, 'not_found', 'Tag not found')
    const body = await jsonBody(c.req.raw)
    if (typeof body.color === 'string' && !/^#[0-9a-f]{6}$/i.test(body.color)) {
      return apiError(400, 'bad_request', 'Tag color must be a six-digit hexadecimal color')
    }
    if (body.isPinned !== undefined && typeof body.isPinned !== 'boolean') {
      return apiError(400, 'bad_request', 'isPinned must be a boolean')
    }
    if (typeof body.name === 'string' && body.isPinned !== undefined) {
      return apiError(400, 'bad_request', 'Rename and pinning have to be sent as separate requests')
    }
    if (typeof body.name === 'string' && body.name.trim() && body.name.trim() !== current.name) {
      const requestedName = body.name.trim().replace(/^#/, '')
      if (!isUsableTagName(requestedName)) return apiError(400, 'bad_request', 'Tag name is invalid')
      const existing = listTags(state).find((tag) => tag.id !== current.id && tagNamesEqual(tag.name, requestedName))
      const nextName = existing?.name ?? requestedName
      // Same subtree cascade as the worker: leaving `a/x` behind when `a` becomes `b` would
      // orphan the whole branch. Deepest first so each pass only sees its own exact name.
      const sourcePrefix = `${current.name}/`
      const family = listTags(state)
        .filter((tag) => tag.id === current.id
          || tag.name.toLocaleLowerCase().startsWith(sourcePrefix.toLocaleLowerCase()))
        .sort((left, right) => right.name.length - left.name.length)
      const remapped = (name: string): string => name.toLocaleLowerCase() === current.name.toLocaleLowerCase()
        ? nextName
        : nextName + name.slice(sourcePrefix.length - 1)
      if (family.some((member) => remapped(member.name).length > LIMITS.tagNameMaxLength)) {
        return apiError(400, 'bad_request', 'Renaming this tag would make a descendant name too long')
      }
      let renamed = 0
      for (const member of family) {
        const target = remapped(member.name)
        if (target === member.name) continue
        for (const note of state.notes.values()) {
          const content = replaceTagInContent(note.content, member.name, target)
          if (content === note.content) continue
          state.notes.set(note.id, refreshNote({ ...note, rev: note.rev + 1, updatedAt: Date.now() }, content))
          renamed++
        }
        state.tagIds.delete(member.name)
        state.tagIds.set(target, member.id)
        const color = body.color === null || typeof body.color === 'string'
          ? body.color
          : state.tagColors.get(target) ?? state.tagColors.get(member.name) ?? null
        state.tagColors.delete(member.name)
        state.tagColors.set(target, color)
        const pinned = state.tagPins.get(member.name) === true || state.tagPins.get(target) === true
        state.tagPins.delete(member.name)
        if (pinned) state.tagPins.set(target, true)
      }
      state.cursor++
      return c.json({ ok: true as const, renamed })
    }
    if (body.color === null || typeof body.color === 'string') state.tagColors.set(current.name, body.color)
    if (typeof body.isPinned === 'boolean') state.tagPins.set(current.name, body.isPinned)
    state.cursor++
    return c.json(listTags(state).find((tag) => tag.id === current.id) ?? current)
  })
  app.post('/api/tags/:id/move', async (c) => {
    const current = listTags(state).find((tag) => tag.id === c.req.param('id'))
    if (!current) return apiError(404, 'not_found', 'Tag not found')
    const body = await jsonBody(c.req.raw)
    if (body.parent === undefined) return apiError(400, 'bad_request', 'parent is required')
    if (body.parent !== null && typeof body.parent !== 'string') {
      return apiError(400, 'bad_request', 'parent must be a string or null')
    }
    const parent = body.parent === null ? '' : body.parent.trim().replace(/^#+/, '')
    if (body.parent !== null && (!parent || !isUsableTagName(parent))) {
      return apiError(400, 'bad_request', 'parent is not a valid tag path')
    }
    const leaf = current.name.split('/').filter(Boolean).at(-1) ?? current.name
    const destination = parent ? `${parent}/${leaf}` : leaf
    if (destination === current.name) return c.json({ ok: true as const, moved: 0 })
    const lower = destination.toLocaleLowerCase()
    const source = current.name.toLocaleLowerCase()
    if (lower === source || lower.startsWith(`${source}/`)) {
      return apiError(400, 'bad_request', 'A tag cannot be moved inside itself')
    }
    const prefix = `${current.name}/`
    const lowerPrefix = prefix.toLocaleLowerCase()
    const family = listTags(state).filter((tag) =>
      tag.name.toLocaleLowerCase() === source || tag.name.toLocaleLowerCase().startsWith(lowerPrefix))
    const remap = (name: string): string => name.toLocaleLowerCase() === source
      ? destination
      : destination + name.slice(prefix.length - 1)
    const outsiders = new Set(listTags(state)
      .filter((tag) => !family.some((member) => member.id === tag.id))
      .map((tag) => tag.name.toLocaleLowerCase()))
    for (const member of family) {
      if (remap(member.name).length > LIMITS.tagNameMaxLength) {
        return apiError(400, 'bad_request', 'Moving this tag would make a descendant name too long')
      }
      if (outsiders.has(remap(member.name).toLocaleLowerCase())) {
        return apiError(409, 'conflict', `A tag named "${remap(member.name)}" already exists`)
      }
    }
    const ordered = [...family].sort((a, b) => b.name.length - a.name.length)
    let moved = 0
    for (const member of ordered) {
      const to = remap(member.name)
      if (to === member.name) continue
      for (const item of state.notes.values()) {
        const content = replaceTagInContent(item.content, member.name, to)
        if (content === item.content) continue
        state.notes.set(item.id, refreshNote({ ...item, rev: item.rev + 1, updatedAt: Date.now() }, content))
      }
      state.tagIds.delete(member.name)
      state.tagIds.set(to, member.id)
      const color = state.tagColors.get(member.name) ?? null
      state.tagColors.delete(member.name)
      state.tagColors.set(to, color)
      const pinned = state.tagPins.get(member.name) === true
      state.tagPins.delete(member.name)
      if (pinned) state.tagPins.set(to, true)
      moved++
    }
    state.cursor++
    return c.json({ ok: true as const, moved })
  })

  app.delete('/api/tags/:id', (c) => {
    const current = listTags(state).find((tag) => tag.id === c.req.param('id'))
    if (!current) return apiError(404, 'not_found', 'Tag not found')
    let affected = 0
    for (const note of state.notes.values()) {
      const content = replaceTagInContent(note.content, current.name, null)
      if (content === note.content) continue
      state.notes.set(note.id, refreshNote({ ...note, rev: note.rev + 1, updatedAt: Date.now() }, content))
      affected++
    }
    state.tagIds.delete(current.name)
    state.tagColors.delete(current.name)
    state.tagPins.delete(current.name)
    state.cursor++
    return c.json({ ok: true as const, affected })
  })

  app.get('/api/search', (c) => {
    const started = performance.now()
    const branches = parseQueryBranches((c.req.query('q') ?? '').trim())
    const limit = Math.max(1, Math.min(100, Number(c.req.query('limit')) || 50))
    const matched = [...state.notes.values()]
      .filter((note) => branches.some((query) => {
        const haystack = `${note.title}\n${note.content}`.toLocaleLowerCase()
        if (!query.terms.every((term) => haystack.includes(term.toLocaleLowerCase()))) return false
        if (!notesCarryEveryTag(note.tags, query.tags)) return false
        if (notesCarryAnyTag(note.tags, query.excludedTags)) return false
        const folderIds = query.folder
          ? folderDescendants(state, [...state.folders.values()].find((folder) => tagKey(folder.name) === tagKey(query.folder!))?.id ?? '__none__')
          : null
        if (folderIds && !folderIds.has(note.folderId ?? '')) return false
        if (query.starred === true && !note.isStarred) return false
        if (query.archived === true && !note.isArchived) return false
        if (query.archived === false && note.isArchived) return false
        if (query.trash ? note.deletedAt === null : note.deletedAt !== null) return false
        if (query.created && !matchesNoteDate(note.createdAt, query.created)) return false
        if (query.updated && !matchesNoteDate(note.updatedAt, query.updated)) return false
        if (query.properties.length) {
          const properties = indexNoteProperties(note.content)
          for (const filter of query.properties) {
            const values = properties.filter((row) => row.keyKey === filter.key.toLocaleLowerCase())
            if (filter.operator === 'exists') {
              if (!values.length) return false
            }
            else if (filter.operator === '=') {
              if (!values.some((row) => row.text?.toLocaleLowerCase() === filter.value?.toLocaleLowerCase())) return false
            }
            else if (!values.length || values.some((row) => row.text?.toLocaleLowerCase() === filter.value?.toLocaleLowerCase())) return false
          }
        }
        return true
      }))
      .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id))
      .slice(0, limit)
    const response: SearchResponse = {
      results: matched.map((note) => ({ note: summarize(note), snippet: deriveExcerpt(note.content, 140), score: 1 })),
      mode: 'like',
      took: Math.max(0, performance.now() - started),
      query: branches[0]!,
    }
    return c.json(response)
  })

  app.post('/api/search/reindex', (c) => c.json({ ok: true as const, queued: state.notes.size }))
  app.get('/api/graph', (c) => {
    const mode = c.req.query('mode') === 'local' ? 'local' : 'global'
    const centerId = c.req.query('center') || null
    const depth = Math.max(1, Math.min(3, Number(c.req.query('depth')) || 1))
    const limit = Math.max(50, Math.min(600, Number(c.req.query('limit')) || 350))
    const needle = (c.req.query('q') ?? '').trim().toLocaleLowerCase()
    const folderId = c.req.query('folderId') ?? ''
    const tag = (c.req.query('tag') ?? '').trim().toLocaleLowerCase()
    const tags = [...new Set((c.req.query('tags') ?? '').split(',').map((item) => item.trim().toLocaleLowerCase()).filter(Boolean))]
      .slice(0, LIMITS.graphTagsMax)
    if (tags.length === 0 && tag) tags.push(tag)
    const tagsMatch = c.req.query('tagsMatch') === 'all' ? 'all' : 'any'
    const includeOrphans = c.req.query('includeOrphans') !== '0'
    const includeUnresolved = c.req.query('includeUnresolved') === '1'
    const showTagNodes = c.req.query('tagNodes') === '1'
    const excluded = [...new Set((c.req.query('excluded') ?? '').split(',').map((item) => item.trim()).filter(Boolean))]
      .slice(0, LIMITS.graphExcludedMax)
    const rawDirection = c.req.query('direction')
    const direction = rawDirection === 'incoming' || rawDirection === 'outgoing' ? rawDirection : 'both'
    const active = [...state.notes.values()]
      .filter((note) => note.deletedAt === null && !note.isArchived)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    const byTitle = new Map<string, Note>()
    for (const note of active) {
      const key = normalizeLinkKey(note.title)
      if (!byTitle.has(key)) byTitle.set(key, note)
    }
    const linkRecords = active.flatMap((note) => extractWikiLinks(note.content).map((link) => ({
      source: note.id,
      target: byTitle.get(link.key)?.id ?? null,
      key: link.key,
      title: wikiNoteTarget(link.target),
    })))
    const allEdges = linkRecords
      .filter((link): link is typeof link & { target: string } => Boolean(link.target && link.target !== link.source))
      .map((link) => ({ source: link.source, target: link.target }))
    const uniqueEdges = [...new Map(allEdges.map((edge) => [`${edge.source}>${edge.target}`, edge])).values()]
    const degree = new Map<string, number>()
    const incoming = new Map<string, number>()
    const outgoing = new Map<string, number>()
    for (const edge of uniqueEdges) {
      degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1)
      degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1)
      outgoing.set(edge.source, (outgoing.get(edge.source) ?? 0) + 1)
      incoming.set(edge.target, (incoming.get(edge.target) ?? 0) + 1)
    }
    let allowed = new Set(active.map((note) => note.id))
    if (mode === 'local' && centerId) {
      allowed = new Set([centerId])
      let frontier = new Set([centerId])
      for (let level = 0; level < depth; level++) {
        const next = new Set<string>()
        for (const edge of uniqueEdges) {
          if (direction !== 'outgoing' && frontier.has(edge.target) && !allowed.has(edge.source)) next.add(edge.source)
          if (direction !== 'incoming' && frontier.has(edge.source) && !allowed.has(edge.target)) next.add(edge.target)
        }
        for (const id of next) allowed.add(id)
        frontier = next
      }
    }
    const dropped = new Set(excluded.filter((id) => id !== centerId))
    const matchesTags = (note: Note) => !tags.length || (tagsMatch === 'all'
      ? tags.every((name) => note.tags.some((item) => item.toLocaleLowerCase() === name))
      : note.tags.some((item) => tags.includes(item.toLocaleLowerCase())))
    const filtered = active.filter((note) => allowed.has(note.id)
      && !dropped.has(note.id)
      && (!needle || note.title.toLocaleLowerCase().includes(needle))
      && (!folderId || note.folderId === folderId)
      && matchesTags(note)
      && (includeOrphans || (degree.get(note.id) ?? 0) > 0))
      .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || b.updatedAt - a.updatedAt)
    const shown = filtered.slice(0, limit)
    const shownIds = new Set(shown.map((note) => note.id))
    const edges = uniqueEdges.filter((edge) => shownIds.has(edge.source) && shownIds.has(edge.target))
    const folders = new Map(listFolders(state).map((folder) => [folder.id, folder]))
    const nodes: GraphResponse['nodes'] = shown.map((note) => ({
      id: note.id,
      title: note.title,
      kind: 'note' as const,
      degree: degree.get(note.id) ?? 0,
      inDegree: incoming.get(note.id) ?? 0,
      outDegree: outgoing.get(note.id) ?? 0,
      folderId: note.folderId,
      folderName: note.folderId ? folders.get(note.folderId)?.name ?? null : null,
      folderColor: note.folderId ? folders.get(note.folderId)?.color ?? null : null,
      tags: note.tags.map((name) => ({ name, color: state.tagColors.get(name) ?? null })),
    }))
    const unresolved = new Map<string, { title: string; sources: Set<string> }>()
    if (includeUnresolved) {
      for (const link of linkRecords) {
        if (link.target !== null || !shownIds.has(link.source)) continue
        if (unresolved.size >= 50 && !unresolved.has(link.key)) continue
        const missing = unresolved.get(link.key) ?? { title: link.title, sources: new Set<string>() }
        missing.sources.add(link.source)
        unresolved.set(link.key, missing)
      }
      for (const [key, missing] of unresolved) {
        const id = `unresolved:${key}`
        nodes.push({ id, title: missing.title, kind: 'unresolved', degree: missing.sources.size,
          inDegree: missing.sources.size, outDegree: 0, folderId: null, folderName: null,
          folderColor: null, tags: [] })
        for (const source of missing.sources) edges.push({ source, target: id })
      }
    }
    const tagsByNote = new Map(nodes.map((node) => [node.id, node.tags]))
    const tagNodes = showTagNodes ? applyTagNodes(nodes, edges, tagsByNote) : { added: 0, dropped: 0 }
    return c.json({
      nodes,
      edges,
      meta: {
        mode,
        centerId: mode === 'local' ? centerId : null,
        depth,
        totalNodes: filtered.length + unresolved.size + tagNodes.added + tagNodes.dropped,
        totalEdges: edges.length,
        truncated: filtered.length > limit || tagNodes.dropped > 0,
        limit,
      },
    })
  })
}

