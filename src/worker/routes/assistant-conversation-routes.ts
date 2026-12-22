import { Hono } from 'hono'
import { MAX_CONVERSATION_TITLE_CHARS, MAX_MESSAGE_CHARS, CONVERSATION_ORIGINS, type AssistantConversationOrigin, CONVERSATION_PAGE_SIZE, MESSAGE_PAGE_SIZE, MESSAGE_FEEDBACK, MAX_FEEDBACK_REASON_CHARS, SAVED_MESSAGE_PAGE_SIZE, type MessageFeedback, type AssistantConversation, type AssistantAnswerVersion } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { isValidId } from '../lib/id'

import { decodeListCursor, decodeMessageCursor, decodeSavedCursor, encodeListCursor, encodeMessageCursor, encodeSavedCursor, optionalTextAllowEmpty, pageSize, requiredId, store, text } from './assistant-route-support'
import { registerConversationExtraRoutes, conversationShareInfo, askedMessageIds, scopeFromQuery } from './assistant-conversation-extra-routes'
export { conversationShareInfo, askedMessageIds, scopeFromQuery }

export const conversationRoutes = new Hono<AppBindings>()

conversationRoutes.get('/note-writes', async (c) => {
  const noteId = requiredId(c.req.query('noteId'))
  return c.json({ conversations: await store(c).noteWriteOrigins(noteId) })
})

conversationRoutes.post('/note-writes', async (c) => {
  const body = await readJson<{ noteId?: unknown, conversationId?: unknown }>(c, JSON_BODY_LIMITS.small)
  const noteId = requiredId(body.noteId)
  const conversationId = requiredId(body.conversationId)
  const s = store(c)
  if (!(await s.getConversation(conversationId))) throw ApiError.notFound('Not found')
  await s.recordNoteWrite(noteId, conversationId)
  return c.json({ ok: true })
})

conversationRoutes.get('/conversations', async (c) => {
  const query = c.req.query('q')?.trim().slice(0, 200)
  const folder = c.req.query('folder')
  const project = c.req.query('project')
  const tag = c.req.query('tag')?.trim().slice(0, 26)
  const note = c.req.query('noteId')
  const filter: { folderId?: string | null, projectId?: string | null, noteId?: string, tagId?: string, origin?: AssistantConversationOrigin, starred?: boolean, pinned?: boolean, archived?: boolean } = {}
  // `folder=none` is the unfiled view; an absent parameter is the whole list.
  if (folder !== undefined) filter.folderId = folder === 'none' ? null : (isValidId(folder) ? folder : 'none')
  // `project=none` reads the conversations that answer under no brief, the same convention as the folder filter.
  if (project !== undefined) filter.projectId = project === 'none' ? null : (isValidId(project) ? project : 'none')
  // A named note narrows to the threads started from it. An id of the wrong shape can only match nothing —
  // never the whole list, which would answer the reader's question with everything they asked to filter out.
  if (note !== undefined) filter.noteId = isValidId(note) ? note : ''
  if (tag) filter.tagId = tag
  // A thread's source is one of four words; anything else is refused rather than silently returning the
  // whole list, which would answer a filter with everything it asked to hide.
  const origin = c.req.query('origin')
  if (origin) {
    if (!(CONVERSATION_ORIGINS as readonly string[]).includes(origin)) throw ApiError.badRequest('Unknown origin.')
    filter.origin = origin as (typeof CONVERSATION_ORIGINS)[number]
  }
  if (c.req.query('starred') === '1') filter.starred = true
  if (c.req.query('pinned') === '1') filter.pinned = true
  // Only `1` and `0` narrow this: an absent parameter is every conversation, archived ones included, which
  // is what a caller with no opinion about filing should get.
  if (c.req.query('archived') === '1') filter.archived = true
  else if (c.req.query('archived') === '0') filter.archived = false
  const cursorParam = c.req.query('cursor')
  const cursor = cursorParam ? decodeListCursor(cursorParam) : null
  if (cursorParam && !cursor) throw ApiError.badRequest('Unknown cursor.')
  const limit = pageSize(c.req.query('limit'), CONVERSATION_PAGE_SIZE, 100)
  // One row past the page says whether there is another without a second count over the same filter.
  const page = await store(c).listConversations(query || undefined, { ...filter, limit: limit + 1, cursor })
  const hasMore = page.length > limit
  const conversations = hasMore ? page.slice(0, limit) : page
  const last = conversations[conversations.length - 1]
  return c.json({ conversations, nextCursor: hasMore && last ? encodeListCursor(last) : null })
})

conversationRoutes.get('/folders', async (c) => c.json(await store(c).conversationFolderSummary()))

conversationRoutes.get('/tags', async (c) => {
  const s = store(c)
  const [tags, counts] = await Promise.all([s.conversationTags(), s.conversationTagCounts()])
  return c.json({ tags: tags.map((tag) => ({ ...tag, count: counts.get(tag.id) ?? 0 })) })
})

conversationRoutes.post('/conversations', async (c) => {
  const body = await readJson<{ title?: unknown, folderId?: unknown, ephemeral?: unknown }>(c, JSON_BODY_LIMITS.small)
  // An untitled thread is a real state the reader returns to, not a missing value: '' is what the row
  // stores for it, so an explicitly empty title must not 400 the whole create.
  const title = optionalTextAllowEmpty(body.title, MAX_CONVERSATION_TITLE_CHARS)
  const s = store(c)
  let folderId: string | null = null
  if (typeof body.folderId === 'string') {
    if (!isValidId(body.folderId) || !(await s.knownFolder(body.folderId))) throw ApiError.badRequest('Unknown folder.')
    folderId = body.folderId
  }
  // A pane of a multi-model workspace is a real thread with real rows, but it is not a
  // conversation the reader starts or keeps: `ephemeral` is what keeps it out of the listings,
  // search and backup, the same promise a temporary chat already makes.
  return c.json({ conversation: await s.createConversation(title, folderId, body.ephemeral === true) }, 201)
})

conversationRoutes.get('/conversations/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const conversation = await s.getConversation(id)
  if (!conversation) throw ApiError.notFound('Conversation not found')
  // A thread is read from its end: the newest page is what opening it costs, and the turns above it
  // arrive when the reader scrolls up and asks. `before` is the oldest row already on screen.
  const limit = pageSize(c.req.query('limit'), MESSAGE_PAGE_SIZE, 500)
  const beforeParam = c.req.query('before')
  const before = beforeParam ? decodeMessageCursor(beforeParam) : null
  if (beforeParam && !before) throw ApiError.badRequest('Unknown cursor.')
  // A search hit opens the thread at the hit rather than at the newest page, so the reader lands on the
  // words they were looking for instead of scrolling back through everything written since. The id is
  // the hit's own message, and it has to be this thread's: a foreign id would otherwise ask a page to
  // end somewhere it has no row.
  const uptoParam = c.req.query('upto')
  let upto: { createdAt: number, id: string } | null = null
  if (uptoParam) {
    if (!isValidId(uptoParam)) throw ApiError.badRequest('Unknown cursor.')
    const hit = await s.getMessage(uptoParam)
    if (!hit || hit.conversationId !== id) throw ApiError.notFound('Message not found')
    upto = { createdAt: hit.createdAt, id: hit.id }
  }
  const [actions, page, withTags, lease, newest] = await Promise.all([
    s.actionStatesForConversation(id),
    s.messages(id, limit + 1, { before, upto }),
    s.tagsForConversations([id]),
    s.readRunLease(id),
    upto ? s.lastMessage(id) : Promise.resolve(null),
  ])
  const hasMore = page.length > limit
  const messages = (hasMore ? page.slice(1) : page).map((message) => ({
    ...message,
    tools: message.tools.map((tool) => (tool.approval
      ? { ...tool, approval: actions.get(tool.approval.id) ?? tool.approval }
      : tool)),
  }))
  // A window that ends at a search hit may have newer turns below it; the reader can go on reading from
  // there, and the button that takes them back to the live end says so.
  const hasNewer = Boolean(upto && newest && messages.at(-1)?.id !== newest.id)
  conversation.tags = withTags.get(id) ?? []
  // The chips name the files; the bytes only ever travel on the model's turn, so the transcript needs
  // the rows and not the contents.
  const wanted = [...new Set(messages.flatMap((entry) => entry.attachments ?? []))]
  // The claim on this conversation answers two questions, and the second one is the reason this is a read
  // of the row rather than `isRunning`. A Worker isolate killed by its CPU limit never reaches `finish`, so
  // it files no assistant row — and the lease it was holding goes on claiming the conversation for the rest
  // of its window. Asked only "is a turn live?", a reader came back to nothing, the watch timed out and
  // said so in a toast, and the words the model had already written were gone. Both halves travel together
  // now: `streaming` for the turn somebody is still holding, `partialText` for the answer the dead one left
  // on the claim, and `partialTruncated` so the screen can say it is showing only the beginning of it.
  //
  // Reporting the claim is the whole of what this read does with it. Filing the fragment as a turn is
  // `claimRun`'s job — a read that wrote the row would also delete the claim whose text it has just handed
  // the screen, so the reader would have to re-open the thread to keep the words they were shown.
  //
  // Scoped by the account like everything else on this table, and reached only after the conversation's own
  // ownership check above: no reader gets another's half answer, however they name the thread.
  // A claim that is neither live nor holding anything is the stale marker this read used to clear, and it
  // still is: only a fragment is a reason to leave a row standing, and `releaseRun` is guarded by the token
  // this read saw, so a turn that claimed the conversation in between keeps its claim.
  const [attachments, branches] = await Promise.all([
    s.chatAttachments(wanted),
    s.messageBranches(id, messages.map((entry) => entry.id)),
    lease.claimed && !lease.running && !lease.text && lease.token !== null
      ? s.releaseRun(id, lease.token)
      : Promise.resolve(),
  ])
  for (const message of messages) {
    const anchored = branches.get(message.id)
    if (anchored?.length) message.branches = anchored
  }
  return c.json({
    conversation,
    messages,
    attachments,
    streaming: lease.running,
    runId: lease.running ? lease.token : null,
    partialText: lease.text,
    partialTruncated: lease.truncated,
    hasMore,
    nextBefore: hasMore && messages[0] ? encodeMessageCursor(messages[0]) : null,
    hasNewer,
  })
})

conversationRoutes.get('/conversations/:id/export', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const conversation = await s.getConversation(id)
  if (!conversation) throw ApiError.notFound('Conversation not found')
  // Every turn, not the newest page: an export is a document the reader keeps, and one that quietly
  // starts 500 messages in looks exactly like a complete one.
  const messages = await s.allMessages(id)
  // Only the turns that actually displaced something: one query per answer that has pages, not per turn.
  const versions: AssistantAnswerVersion[] = []
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.versionCount) continue
    versions.push(...await s.listAnswerVersions(message.id))
  }
  return c.json({
    format: 'inkstone-conversation',
    version: 1,
    exportedAt: Date.now(),
    conversation,
    messages,
    versions,
  })
})

conversationRoutes.get('/conversations/:id/messages/:messageId/versions', async (c) => {
  const s = store(c)
  const conversationId = requiredId(c.req.param('id'))
  const messageId = requiredId(c.req.param('messageId'))
  const message = await s.getMessage(messageId)
  if (!message || message.conversationId !== conversationId || message.role !== 'assistant') {
    throw ApiError.notFound('Message not found')
  }
  return c.json({ versions: await s.listAnswerVersions(messageId) })
})

conversationRoutes.post('/conversations/:id/messages/:messageId/versions/:versionId/activate', async (c) => {
  const s = store(c)
  const conversationId = requiredId(c.req.param('id'))
  const messageId = requiredId(c.req.param('messageId'))
  const versionId = requiredId(c.req.param('versionId'))
  const message = await s.getMessage(messageId)
  if (!message || message.conversationId !== conversationId || message.role !== 'assistant') {
    throw ApiError.notFound('Message not found')
  }
  // A turn that is still streaming cannot be exchanged: the row is being written under this swap.
  if (await s.isRunning(conversationId)) throw ApiError.conflict('Stop the running reply first.')
  const swapped = await s.swapAnswerVersion(messageId, versionId)
  if (!swapped) throw ApiError.notFound('Answer version not found')
  return c.json({ message: swapped })
})

conversationRoutes.patch('/conversations/:id/messages/:messageId', async (c) => {
  const s = store(c)
  const conversationId = requiredId(c.req.param('id'))
  const messageId = requiredId(c.req.param('messageId'))
  const body = await readJson<{ content?: unknown, keepBranch?: unknown, branchTitle?: unknown }>(c, JSON_BODY_LIMITS.small)
  const content = text(body.content, MAX_MESSAGE_CHARS)
  if (!(await s.getConversation(conversationId))) throw ApiError.notFound('Conversation not found')
  const message = await s.getMessage(messageId)
  if (!message || message.conversationId !== conversationId) throw ApiError.notFound('Message not found')
  if (message.role !== 'user') throw ApiError.badRequest('Only your own message can be edited.')
  if (message.source === 'import') throw ApiError.conflict('A message restored from a backup cannot be edited.')
  if (await s.isRunning(conversationId)) throw ApiError.conflict('Stop the running reply first.')
  // What the edit takes with it is read from the turn's own place in the thread. Scanning the newest page
  // for it 404'd on any question older than that page, so a long conversation could not be edited at all.
  const later = await s.messagesAfter(conversationId, messageId)
  // An edit removes every turn after it, and those turns were drawn from words that are about to change.
  // A reader who wants them back gets the whole thread copied into a branch first: the copy is made
  // before a row is deleted, so the recovery path is a real one rather than a version nobody can reach.
  let branch: AssistantConversation | null = null
  if (body.keepBranch === true && later.length) {
    const asked = typeof body.branchTitle === 'string' ? body.branchTitle.trim() : ''
    const source = await s.getConversation(conversationId)
    const title = (asked || source?.title || 'Untitled').slice(0, MAX_CONVERSATION_TITLE_CHARS)
    branch = await s.forkConversation(conversationId, later[later.length - 1]!.id, title, false, messageId)
  }
  await s.updateMessageContent(messageId, content)
  for (const entry of later) await s.deleteMessage(entry.id)
  await s.clearSummary(conversationId)
  return c.json({ message: await s.getMessage(messageId), removed: later.length, branch })
})

conversationRoutes.delete('/conversations/:id/messages/:messageId', async (c) => {
  const s = store(c)
  const conversationId = requiredId(c.req.param('id'))
  const messageId = requiredId(c.req.param('messageId'))
  if (!(await s.getConversation(conversationId))) throw ApiError.notFound('Conversation not found')
  const message = await s.getMessage(messageId)
  if (!message || message.conversationId !== conversationId) throw ApiError.notFound('Message not found')
  if (await s.isRunning(conversationId)) throw ApiError.conflict('Stop the running reply first.')
  // A turn is a pair, and half of one is a question with no answer under it: the reply that followed the
  // reader's own row goes too. Anything after that pair is a turn the reader has not touched. The pair is
  // read by position under the named row, so a turn above the newest page of a long thread is deletable.
  const [answer] = await s.messagesAfter(conversationId, messageId, 1)
  const removed = message.role === 'user' && answer?.role === 'assistant' ? [message, answer] : [message]
  for (const entry of removed) await s.deleteMessage(entry.id)
  await s.clearSummary(conversationId)
  // The page the screen redraws from, which is deliberately still a page.
  return c.json({ removed: removed.map((entry) => entry.id), messages: await s.messages(conversationId) })
})

conversationRoutes.patch('/conversations/:id/messages/:messageId/feedback', async (c) => {
  const s = store(c)
  const conversationId = requiredId(c.req.param('id'))
  const messageId = requiredId(c.req.param('messageId'))
  const body = await readJson<{ feedback?: unknown, reason?: unknown }>(c, JSON_BODY_LIMITS.small)
  // `null` is a real answer here — the reader pressing the same thumb twice takes it back — and an
  // unknown word is refused rather than stored, so a client that invents a third verdict finds out.
  const asked = body.feedback
  const feedback = asked === null
    ? null
    : typeof asked === 'string' && (MESSAGE_FEEDBACK as readonly string[]).includes(asked)
      ? asked as MessageFeedback
      : undefined
  if (feedback === undefined) throw ApiError.badRequest('A verdict is "up", "down" or null.')
  // A downvote may say what was wrong; an upvote may not, and clearing the verdict clears the reason with it.
  let reason: string | undefined
  if (body.reason !== undefined && body.reason !== null) {
    if (feedback !== 'down') throw ApiError.badRequest('Only a downvote can carry a reason.')
    if (typeof body.reason !== 'string') throw ApiError.badRequest('A reason must be text.')
    // Control characters are stripped so the value cannot smuggle a terminal escape or a line break into a
    // log or a screen; the whole thing is then bounded to the one field's length.
    const cleaned = body.reason.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, MAX_FEEDBACK_REASON_CHARS)
    if (cleaned) reason = cleaned
  }
  if (!(await s.getConversation(conversationId))) throw ApiError.notFound('Conversation not found')
  const message = await s.getMessage(messageId)
  if (!message || message.conversationId !== conversationId) throw ApiError.notFound('Message not found')
  if (message.role !== 'assistant') throw ApiError.badRequest('Only an answer can be rated.')
  await s.setMessageFeedback(messageId, feedback, reason)
  return c.json({ message: await s.getMessage(messageId) })
})

conversationRoutes.post('/conversations/:id/messages/:messageId/saved', async (c) => {
  const s = store(c)
  const conversationId = requiredId(c.req.param('id'))
  const messageId = requiredId(c.req.param('messageId'))
  if (!(await s.getConversation(conversationId))) throw ApiError.notFound('Conversation not found')
  const message = await s.getMessage(messageId)
  if (!message || message.conversationId !== conversationId) throw ApiError.notFound('Message not found')
  const flipped = await s.toggleMessageSaved(messageId)
  if (!flipped) throw ApiError.notFound('Message not found')
  return c.json({ conversationId, messageId, saved: flipped.saved, savedAt: flipped.savedAt })
})

conversationRoutes.get('/saved-messages', async (c) => {
  const cursorParam = c.req.query('cursor')
  const cursor = cursorParam ? decodeSavedCursor(cursorParam) : null
  // A cursor that does not decode is a caller composing one, not a reader at the end of a shelf: refused
  // rather than answered with the first page, which would quietly show the same rows twice.
  if (cursorParam && !cursor) throw ApiError.badRequest('Unknown cursor.')
  const limit = pageSize(c.req.query('limit'), SAVED_MESSAGE_PAGE_SIZE, 100)
  const s = store(c)
  // One row past the page, trimmed back: the same trick the conversation list uses to say whether there is
  // more without a second count over the filter.
  const page = await s.listSavedMessages({ limit: limit + 1, before: cursor })
  const hasMore = page.length > limit
  const items = hasMore ? page.slice(0, limit) : page
  const last = items[items.length - 1]
  return c.json({ items, nextCursor: hasMore && last ? encodeSavedCursor(last) : null })
})

conversationRoutes.post('/conversations/:id/messages/delete', async (c) => {
  const s = store(c)
  const conversationId = requiredId(c.req.param('id'))
  const body = await readJson<{ ids?: unknown }>(c, JSON_BODY_LIMITS.small)
  const ids = (Array.isArray(body.ids) ? body.ids : []).filter((id): id is string => typeof id === 'string' && isValidId(id))
  if (!ids.length) throw ApiError.badRequest('Select at least one message.')
  if (!(await s.getConversation(conversationId))) throw ApiError.notFound('Conversation not found')
  if (await s.isRunning(conversationId)) throw ApiError.conflict('Stop the running reply first.')
  const removed = await s.deleteMessages(conversationId, ids)
  return c.json({ removed, messages: await s.messages(conversationId) })
})

registerConversationExtraRoutes(conversationRoutes)
