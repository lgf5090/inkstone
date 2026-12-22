import { Hono } from 'hono'
import { MAX_CONVERSATION_TITLE_CHARS, MAX_MESSAGE_CHARS, normalizeConversationSettings, normalizeQuestionAnswers, unknownConversationSettingKeys, MAX_ARTIFACT_CONTENT_CHARS, MAX_ARTIFACT_TITLE_CHARS, MAX_ARTIFACTS_PER_CONVERSATION, titleFromMessage } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { isValidId } from '../lib/id'
import { ArtifactVersionConflictError } from '../assistant/store'
import { ChatShareStore, conversationSharePasswordHash, messageScope, MAX_SHARED_PICK, type ChatShareRow } from '../assistant/share'
import { deleteChatObject } from '../assistant/chat-files'
import { optionalText, requiredId, store, text } from './assistant-route-support'

export function registerConversationExtraRoutes(router: Hono<AppBindings>): void {
router.get('/conversations/:id/share', async (c) => {
  const userId = c.get('userId')
  const conversationId = requiredId(c.req.param('id'))
  const shares = new ChatShareStore(c.env.DB, userId)
  if (!(await shares.liveConversationExists(conversationId))) throw ApiError.notFound('Conversation not found')
  const row = await shares.shareFor(conversationId, messageScope(askedMessageIds(scopeFromQuery(c.req.query('messageIds')))))
  return c.json({ share: row ? conversationShareInfo(row, new URL(c.req.url).origin) : null })
})

router.post('/conversations/:id/share', async (c) => {
  const userId = c.get('userId')
  const conversationId = requiredId(c.req.param('id'))
  const body = await readJson<{ password?: unknown, expiresIn?: unknown, rotate?: unknown, messageIds?: unknown }>(c, JSON_BODY_LIMITS.small)
  const assistant = store(c)
  const shares = new ChatShareStore(c.env.DB, userId)
  if (!(await shares.liveConversationExists(conversationId))) throw ApiError.notFound('Conversation not found')
  const picked = askedMessageIds(body.messageIds)
  // Checked here and only here: this is the one request where the ids came from the reader's screen, so a
  // turn that is not in this conversation is a mistake worth refusing rather than a link worth writing.
  if (picked.length && (await shares.messagesInConversation(conversationId, picked)).length !== picked.length) {
    throw ApiError.badRequest('Those messages are not in this conversation')
  }
  const scope = messageScope(picked)
  if (
    body.expiresIn !== undefined &&
    body.expiresIn !== null &&
    (!Number.isFinite(body.expiresIn) || (body.expiresIn as number) < 0)
  ) {
    throw ApiError.badRequest('expiresIn must be a non-negative number or null')
  }
  const expiresAt = typeof body.expiresIn === 'number' && body.expiresIn > 0
    ? Date.now() + Math.min(body.expiresIn, 365 * 24 * 60 * 60 * 1000)
    : null
  const passcode = await conversationSharePasswordHash(body.password)
  const written = await shares.upsertShare({
    conversationId,
    scope,
    passwordHash: passcode.hash,
    expiresAt,
    now: Date.now(),
    replacePassword: passcode.named,
    replaceExpiry: body.expiresIn !== undefined,
    rotate: body.rotate === true,
  })
  if (!written) throw new ApiError(409, 'conflict', 'Share state changed. Refresh and try again')
  const row = await shares.shareFor(conversationId, scope)
  await assistant.recordActivity('conversation.shared', row!.slug)
  return c.json({ share: conversationShareInfo(row!, new URL(c.req.url).origin) })
})

router.delete('/conversations/:id/share', async (c) => {
  const userId = c.get('userId')
  const conversationId = requiredId(c.req.param('id'))
  const shares = new ChatShareStore(c.env.DB, userId)
  await shares.deleteShare(conversationId, messageScope(askedMessageIds(scopeFromQuery(c.req.query('messageIds')))))
  return c.json({ ok: true })
})

router.post('/conversations/:id/fork', async (c) => {
  const s = store(c)
  const conversationId = requiredId(c.req.param('id'))
  const body = await readJson<{ messageId?: unknown, title?: unknown, ephemeral?: unknown }>(c, JSON_BODY_LIMITS.small)
  const messageId = requiredId(body.messageId)
  // The title is the client's, because a name is interface copy and the worker carries no catalog. It is
  // clamped here the way every other stored title is, and the source's own name is the fallback.
  const source = await s.getConversation(conversationId)
  if (!source) throw ApiError.notFound('Conversation not found')
  const asked = typeof body.title === 'string' ? body.title.trim() : ''
  const title = (asked || source.title || 'Untitled').slice(0, MAX_CONVERSATION_TITLE_CHARS)
  const fork = await s.forkConversation(conversationId, messageId, title, body.ephemeral === true)
  if (!fork) throw ApiError.notFound('Message not found')
  await s.recordActivity('conversation.forked', fork.title)
  return c.json({ conversation: fork, messages: await s.messages(fork.id) })
})

router.patch('/conversations/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const body = await readJson<{ title?: unknown, pinned?: unknown, starred?: unknown, archived?: unknown, folderId?: unknown, projectId?: unknown, noteId?: unknown, settings?: unknown }>(c, JSON_BODY_LIMITS.small)
  if (typeof body.title === 'string') await s.renameConversation(id, text(body.title, MAX_CONVERSATION_TITLE_CHARS))
  if (typeof body.pinned === 'boolean') await s.setConversationPinned(id, body.pinned)
  if (typeof body.starred === 'boolean') await s.setConversationStarred(id, body.starred)
  if (typeof body.archived === 'boolean') await s.setConversationArchived(id, body.archived)
  if (body.folderId === null) await s.setConversationFolder(id, null)
  else if (typeof body.folderId === 'string') {
    if (!isValidId(body.folderId) || !(await s.knownFolder(body.folderId))) throw ApiError.badRequest('Unknown folder.')
    await s.setConversationFolder(id, body.folderId)
  }
  // Where the thread came from. Only a note this account owns can be named, and the store keeps the
  // first answer, so a later turn cannot re-label a conversation under the reader.
  // Null is the reader taking the label off — the one write that is allowed to overwrite the first answer,
  // because overwriting is what was asked. An id of the wrong shape is refused rather than dropped: a body
  // that names a note and names nothing must not answer "done" while having changed nothing, which is how a
  // mislabelled thread would stay mislabelled forever.
  if (body.noteId === null) await s.clearConversationNote(id)
  else if (typeof body.noteId === 'string') {
    if (!isValidId(body.noteId) || !(await s.knownNote(body.noteId))) throw ApiError.badRequest('Unknown note.')
    await s.setConversationNote(id, body.noteId)
  }
  // Null is a real answer — the conversation leaves the project — and an unknown id is refused rather
  // than kept, so a conversation cannot go on inheriting instructions nobody can edit.
  if (body.projectId === null) await s.setConversationProject(id, null)
  else if (typeof body.projectId === 'string') {
    if (!isValidId(body.projectId) || !(await s.getProject(body.projectId))) throw ApiError.badRequest('Unknown project.')
    await s.setConversationProject(id, body.projectId)
  }
  // This thread's own overrides. An unknown key is refused by name rather than dropped: a client that
  // sends `temprature` and is told "done" believes a setting it never changed.
  if (body.settings !== undefined) {
    if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) {
      throw ApiError.badRequest('Conversation settings must be an object.')
    }
    const unknown = unknownConversationSettingKeys(body.settings)
    if (unknown.length) throw ApiError.badRequest(`Unknown conversation setting: ${unknown[0]}`)
    await s.setConversationSettings(id, normalizeConversationSettings(body.settings))
  }
  const conversation = await s.getConversation(id)
  if (conversation) conversation.tags = (await s.tagsForConversations([id])).get(id) ?? []
  return c.json({ conversation })
})

router.get('/conversations/:id/questions', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  return c.json({ questions: await s.pendingQuestions(id) })
})

router.post('/conversations/:id/questions/:questionId/answer', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const questionId = requiredId(c.req.param('questionId'))
  const question = await s.getQuestion(questionId)
  // A question from another conversation is reported as missing, the same way a foreign id is everywhere
  // else: saying "that belongs to another thread" would confirm the thread exists.
  if (!question || question.conversationId !== id) throw ApiError.notFound('Question not found')
  if (question.status !== 'pending') throw ApiError.conflict('That question is no longer waiting for an answer.')
  const body = await readJson<{ answers?: unknown }>(c, JSON_BODY_LIMITS.small)
  const answers = normalizeQuestionAnswers(question.questions, body.answers)
  const missing = question.questions.find((entry) => entry.required
    && (answers[entry.id] === undefined || (Array.isArray(answers[entry.id]) && (answers[entry.id] as string[]).length === 0)))
  if (missing) throw ApiError.badRequest(`An answer is required for "${missing.title.slice(0, 80)}".`)
  const answered = await s.answerQuestion(questionId, answers)
  if (!answered) throw ApiError.conflict('That question is no longer waiting for an answer.')
  return c.json({ question: answered })
})

router.post('/conversations/:id/questions/:questionId/cancel', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const questionId = requiredId(c.req.param('questionId'))
  const question = await s.getQuestion(questionId)
  if (!question || question.conversationId !== id) throw ApiError.notFound('Question not found')
  const cancelled = await s.cancelQuestion(questionId)
  if (!cancelled) throw ApiError.conflict('That question is no longer waiting for an answer.')
  return c.json({ question: cancelled })
})

router.post('/conversations/promote', async (c) => {
  const body = await readJson<{ title?: unknown, noteId?: unknown, messages?: unknown }>(c, JSON_BODY_LIMITS.settings)
  const entries = Array.isArray(body.messages) ? body.messages.slice(0, 40) : []
  const parsed: Array<{ role: 'user' | 'assistant', content: string }> = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const row = entry as Record<string, unknown>
    const role = row.role === 'assistant' ? 'assistant' : row.role === 'user' ? 'user' : null
    const content = typeof row.content === 'string' ? row.content.trim().slice(0, MAX_MESSAGE_CHARS) : ''
    if (!role || !content) continue
    parsed.push({ role, content })
  }
  if (!parsed.length) throw ApiError.badRequest('There is nothing to promote yet.')
  const s = store(c)
  let noteId: string | null = null
  if (typeof body.noteId === 'string' && body.noteId) {
    if (!isValidId(body.noteId) || !(await s.knownNote(body.noteId))) throw ApiError.badRequest('Unknown note.')
    noteId = body.noteId
  }
  const firstUser = parsed.find((entry) => entry.role === 'user')?.content ?? parsed[0]!.content
  const title = text(typeof body.title === 'string' && body.title.trim() ? body.title : titleFromMessage(firstUser), MAX_CONVERSATION_TITLE_CHARS)
  const conversation = await s.createConversation(title, null, false, null, noteId, 'chat')
  const messages = []
  for (const entry of parsed) {
    messages.push(await s.addMessage({ conversationId: conversation.id, role: entry.role, content: entry.content, source: 'chat' }))
  }
  return c.json({ conversation, messages }, 201)
})

router.post('/conversations/:id/tags', async (c) => {  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const body = await readJson<{ tagId?: unknown }>(c, JSON_BODY_LIMITS.small)
  const tagId = requiredId(body.tagId)
  if (!(await s.knownTag(tagId))) throw ApiError.badRequest('Unknown tag.')
  await s.addConversationTag(id, tagId)
  return c.json({ ok: true })
})

router.delete('/conversations/:id/tags/:tagId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const tagId = requiredId(c.req.param('tagId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  await s.removeConversationTag(id, tagId)
  return c.json({ ok: true })
})

router.get('/conversations/:id/branches', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const branches = await s.conversationBranches(id)
  if (!branches) throw ApiError.notFound('Conversation not found')
  return c.json(branches)
})

router.get('/conversations/:id/artifacts', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  return c.json({ artifacts: await s.listArtifacts(id) })
})

router.post('/conversations/:id/artifacts', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const body = await readJson<{ title?: unknown, content?: unknown }>(c, JSON_BODY_LIMITS.artifact)
  // The body is not trimmed: a draft is the document itself, and a code block's own leading whitespace is
  // part of what the reader is editing. Empty after whitespace is still refused, because a draft with
  // nothing in it is not a document the panel can show.
  const raw = body.content
  // An empty draft is a real document the reader is about to type into; it is not a missing value. The
  // panel's "new draft" button depends on this, so only a non-string is refused.
  if (typeof raw !== 'string') throw ApiError.badRequest('A draft needs a body.')
  if (await s.countArtifacts(id) >= MAX_ARTIFACTS_PER_CONVERSATION) {
    throw ApiError.conflict(`A conversation can hold ${MAX_ARTIFACTS_PER_CONVERSATION} drafts.`)
  }
  const title = optionalText(body.title, MAX_ARTIFACT_TITLE_CHARS) ?? ''
  const artifact = await s.createArtifact({ conversationId: id, title, content: raw.slice(0, MAX_ARTIFACT_CONTENT_CHARS), source: 'user' })
  return c.json({ artifact }, 201)
})

router.patch('/conversations/:id/artifacts/:artifactId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const artifactId = requiredId(c.req.param('artifactId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const existing = await s.getArtifact(artifactId)
  if (!existing || existing.conversationId !== id) throw ApiError.notFound('Draft not found')
  const body = await readJson<{
    title?: unknown
    content?: unknown
    noteId?: unknown
    baseVersion?: unknown
    source?: unknown
    messageId?: unknown
  }>(c, JSON_BODY_LIMITS.artifact)
  const patch: { title?: string, content?: string, noteId?: string | null } = {}
  // Empty is a real answer on both fields here: a reader clearing a draft's name has left it untitled, and
  // one clearing its body has emptied it on purpose. Neither is a mistake to be refused.
  if (typeof body.title === 'string') patch.title = body.title.slice(0, MAX_ARTIFACT_TITLE_CHARS)
  if (typeof body.content === 'string') patch.content = body.content.slice(0, MAX_ARTIFACT_CONTENT_CHARS)
  // `null` unlinks the draft, which is a state the panel offers; a missing key leaves the link alone.
  if (body.noteId === null) patch.noteId = null
  else if (typeof body.noteId === 'string') patch.noteId = requiredId(body.noteId)
  // `baseVersion` is optional for older clients; the panel always sends it so a write that read v3 cannot
  // overwrite a v4 that arrived while the reader was typing. `source` says whether the words were typed
  // by the reader or applied from an assistant answer; it changes how the version row is stored, not who
  // is allowed to write.
  let baseVersion: number | undefined
  if (body.baseVersion !== undefined) {
    if (typeof body.baseVersion !== 'number' || !Number.isInteger(body.baseVersion) || body.baseVersion < 1) {
      throw ApiError.badRequest('baseVersion must be a positive integer.')
    }
    baseVersion = body.baseVersion
  }
  let source: 'user' | 'assistant' | undefined
  if (body.source !== undefined) {
    if (body.source !== 'user' && body.source !== 'assistant') throw ApiError.badRequest('Unknown draft source.')
    source = body.source
  }
  const messageId = typeof body.messageId === 'string' ? requiredId(body.messageId) : null
  const artifact = await s.updateArtifact(artifactId, patch, { baseVersion, source, messageId }).catch((error: unknown) => {
    if (error instanceof ArtifactVersionConflictError) throw ApiError.conflict('The draft changed while it was being edited.')
    throw error
  })
  if (!artifact) throw ApiError.notFound('Draft not found')
  return c.json({ artifact })
})

router.get('/conversations/:id/artifacts/:artifactId/versions', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const artifactId = requiredId(c.req.param('artifactId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const artifact = await s.getArtifact(artifactId)
  if (!artifact || artifact.conversationId !== id) throw ApiError.notFound('Draft not found')
  return c.json({ versions: await s.listArtifactVersions(artifactId) })
})

router.get('/conversations/:id/artifacts/:artifactId/versions/:versionId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const artifactId = requiredId(c.req.param('artifactId'))
  const versionId = requiredId(c.req.param('versionId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const artifact = await s.getArtifact(artifactId)
  if (!artifact || artifact.conversationId !== id) throw ApiError.notFound('Draft not found')
  const version = await s.getArtifactVersion(artifactId, versionId)
  if (!version) throw ApiError.notFound('Draft version not found')
  return c.json({ version })
})

router.post('/conversations/:id/artifacts/:artifactId/versions/:versionId/restore', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const artifactId = requiredId(c.req.param('artifactId'))
  const versionId = requiredId(c.req.param('versionId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const artifact = await s.getArtifact(artifactId)
  if (!artifact || artifact.conversationId !== id) throw ApiError.notFound('Draft not found')
  const restored = await s.restoreArtifactVersion(artifactId, versionId)
  if (!restored) throw ApiError.notFound('Draft version not found')
  return c.json({ artifact: restored })
})

router.delete('/conversations/:id/artifacts/:artifactId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const artifactId = requiredId(c.req.param('artifactId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const existing = await s.getArtifact(artifactId)
  if (!existing || existing.conversationId !== id) throw ApiError.notFound('Draft not found')
  await s.deleteArtifact(artifactId)
  return c.json({ ok: true })
})

router.delete('/conversations/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  // The files are read out before the turns that name them are deleted: afterwards there is nothing
  // left to say which objects belonged to this thread, and the bytes would be storage nobody can reach.
  const attachmentIds = await s.conversationAttachmentIds(id)
  const files = await s.chatAttachmentRows(attachmentIds)
  await s.releaseRun(id)
  await s.deleteConversation(id)
  await s.deleteChatAttachments(attachmentIds)
  for (const file of files) {
    try {
      await deleteChatObject(c.env, file.key)
    } catch {
      // Best-effort: the row is already gone, so a failed object delete leaves bytes that no surface can
      // reach rather than a thread that half-disappeared. The hourly sweep is the second chance.
    }
  }
  return c.json({ deleted: true })
})

router.delete('/conversations', async (c) => {
  const body = await readJson<{ confirm?: string }>(c, JSON_BODY_LIMITS.small)
  if (body.confirm !== 'DELETE') throw ApiError.badRequest('Type DELETE to confirm.')
  const s = store(c)
  const files = await s.allChatAttachments()
  const deleted = await s.deleteAllConversations()
  await s.deleteChatAttachments(files.map((file) => file.id))
  for (const file of files) {
    try {
      await deleteChatObject(c.env, file.key)
    } catch {
      // Best-effort, for the same reason as the single-conversation delete above.
    }
  }
  return c.json({ deleted })
})
}

export function conversationShareInfo(row: ChatShareRow, origin: string): {
  slug: string
  url: string
  hasPassword: boolean
  expiresAt: number | null
  views: number
  createdAt: number
} {
  return {
    slug: row.slug,
    url: `${origin.replace(/\/$/, '')}/c/${encodeURIComponent(row.slug)}`,
    hasPassword: Boolean(row.password_hash),
    expiresAt: row.expires_at,
    views: row.views,
    createdAt: row.created_at,
  }
}

export function askedMessageIds(asked: unknown): string[] {
  if (asked === undefined || asked === null) return []
  if (!Array.isArray(asked)) throw ApiError.badRequest('messageIds must be an array of message ids')
  const named = [...new Set<unknown>(asked)]
  if (named.length > MAX_SHARED_PICK) throw ApiError.badRequest(`Pick at most ${MAX_SHARED_PICK} messages`)
  const ids: string[] = []
  for (const id of named) {
    if (!isValidId(id)) throw ApiError.badRequest('messageIds must be message ids')
    ids.push(id)
  }
  return ids
}

export function scopeFromQuery(value: string | undefined): unknown {
  if (value === undefined) return undefined
  return value ? value.split(',') : []
}
