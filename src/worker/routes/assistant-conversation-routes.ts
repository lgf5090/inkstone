/** Conversation, message, share, question and artifact routes for the assistant API. */
import { Hono } from 'hono'
import { MAX_CONVERSATION_TITLE_CHARS, MAX_MESSAGE_CHARS, CONVERSATION_ORIGINS, normalizeConversationSettings, normalizeQuestionAnswers, unknownConversationSettingKeys, type AssistantConversationOrigin, CONVERSATION_PAGE_SIZE, MESSAGE_PAGE_SIZE, MAX_ARTIFACT_CONTENT_CHARS, MAX_ARTIFACT_TITLE_CHARS, MAX_ARTIFACTS_PER_CONVERSATION, MESSAGE_FEEDBACK, MAX_FEEDBACK_REASON_CHARS, SAVED_MESSAGE_PAGE_SIZE, type MessageFeedback, titleFromMessage, type AssistantConversation, type AssistantAnswerVersion } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { isValidId } from '../lib/id'
import { ArtifactVersionConflictError } from '../assistant/store'
import { ChatShareStore, conversationSharePasswordHash, messageScope, MAX_SHARED_PICK, type ChatShareRow } from '../assistant/share'
import { deleteChatObject } from '../assistant/chat-files'
import { decodeListCursor, decodeMessageCursor, decodeSavedCursor, encodeListCursor, encodeMessageCursor, encodeSavedCursor, optionalText, optionalTextAllowEmpty, pageSize, requiredId, store, text } from './assistant-route-support'
export const conversationRoutes = new Hono<AppBindings>()
// -------------------------------------------------------------- conversations

/**
 * The conversations that wrote one note.
 *
 * The notebook's backlink panel asks this beside the note's own `[[links]]`, because a note the assistant
 * wrote has none: what points at it is a conversation, and a conversation is not a note. The note id is
 * validated by shape and the store's own `user_id` filter bounds what a foreign id could reach, so this
 * route cannot be used to read another account's threads.
 */
conversationRoutes.get('/note-writes', async (c) => {
  const noteId = requiredId(c.req.query('noteId'))
  return c.json({ conversations: await store(c).noteWriteOrigins(noteId) })
})

/**
 * Record that the reader's own save wrote a note.
 *
 * The model's `create_note` tool files this row itself, but a note made from a reply is written by the
 * browser and never passes through the worker. The row is the note's "from a conversation" backlink,
 * so the client reports it after the note exists; an absent report leaves the note intact and only its
 * backlink missing. Both ids are checked, and the conversation has to be this account's: the panel joins
 * the row back to a thread, and a thread id from somewhere else would be a link with nothing at the end.
 */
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

/** The note folder tree, with how many conversations each folder holds. */
conversationRoutes.get('/folders', async (c) => c.json(await store(c).conversationFolderSummary()))

/** The reader's tags with conversation counts, so the filter row can hide what labels nothing. */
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

/**
 * One conversation as a file.
 *
 * The Markdown export is a document to read; this one is the record — every stored field, plus the
 * answers the thread could page back to — so a conversation can leave the app without losing the parts
 * the transcript does not print. It is not the backup format: this is one thread, and it is not meant
 * to be imported.
 */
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

/**
 * The answers this turn said before the reader asked again.
 *
 * Both routes check the message belongs to the conversation in the path: the store binds `user_id` to
 * every query, so the only thing a foreign id could otherwise reach is another of the same reader's
 * threads — and paging one turn's answers into another turn's bubble is a data leak of a kind the reader
 * would notice as a bug in their own words.
 */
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

/**
 * Rewrite what the reader asked, or take the turn back.
 *
 * Both are the reader's own row: an edit is a retype of their words, so the answer it drew — which was
 * written from the text that is now gone — is removed with it and the client asks again. A delete takes
 * the pair. Either way the conversation's rollup is dropped, because the paragraph described rows that
 * no longer stand as they were.
 *
 * A turn still being written is refused rather than raced: the runner is appending to the same table.
 */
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

/**
 * Keep one answer, or take it back off the shelf.
 *
 * A press toggles and nothing else: there is no body to read, so there is no state a client can claim and
 * have refused. The answer is the row re-read after the write, which is the only version of the truth this
 * route can give — a response computed from what the request asked for would say "kept" about a turn that
 * was deleted while the statement was in flight, and the shelf would then hold a mark nobody stored.
 *
 * The pairing check is the one every other turn route makes, and it is not decoration: it is what stops a
 * request naming one conversation and another's message, which the account filter alone would let through
 * because both rows belong to the reader.
 */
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

/**
 * The answers the reader has kept, newest kept first, each with the thread it belongs to.
 *
 * The thread comes back with the row because the shelf's one job is getting the reader back to an answer:
 * a list of message ids they cannot open is a list of nothing. Page bounds are opaque cursors over the
 * order the list uses, so a keep made while the reader is scrolling cannot repeat a row or drop one.
 */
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

/**
 * Deletes a selection of turns.
 *
 * Registered before the single-message `DELETE` below would not conflict — the paths differ — but it is
 * kept beside the fork because both are bulk operations on one conversation, and both take their input
 * in the body rather than in the path.
 */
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

/** A published link, in the shape the settings panel draws. */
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

/**
 * The turns a share request names. Absent, or nothing, is the whole thread — which is what every link
 * made before a reader could pick meant, and what a link for the whole of it still means.
 *
 * Only the shape is checked here. Whether those turns are really in the conversation is a separate
 * question, and one only creating a link has to answer: a read or a revoke names the link that exists,
 * and a reader who has since deleted the messages it pointed at must still be able to find and take down
 * what they published.
 */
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

/** The scope a read or a revoke names, taken from the query string the panel sends. */
export function scopeFromQuery(value: string | undefined): unknown {
  if (value === undefined) return undefined
  return value ? value.split(',') : []
}

/**
 * The link a conversation is published behind, if any.
 *
 * Emitted with the origin in it because the reader's next act is to paste it somewhere; the settings
 * panel is the only caller, and a client that had to assemble a URL would be a second place the format
 * lives. The scope comes in the query so the panel can ask about the link it is showing rather than the
 * thread's own, which are two different links once the reader has narrowed one.
 */
conversationRoutes.get('/conversations/:id/share', async (c) => {
  const userId = c.get('userId')
  const conversationId = requiredId(c.req.param('id'))
  const shares = new ChatShareStore(c.env.DB, userId)
  if (!(await shares.liveConversationExists(conversationId))) throw ApiError.notFound('Conversation not found')
  const row = await shares.shareFor(conversationId, messageScope(askedMessageIds(scopeFromQuery(c.req.query('messageIds')))))
  return c.json({ share: row ? conversationShareInfo(row, new URL(c.req.url).origin) : null })
})

/**
 * Publishes a conversation, or refreshes the link it already has.
 *
 * `rotate` is the reader's "give me a new address" — the old slug stops resolving the moment it lands,
 * which is the only way to un-share a link somebody already has a copy of. Everything else about the
 * request is optional and keeps what it had, so the panel can send one field at a time.
 */
conversationRoutes.post('/conversations/:id/share', async (c) => {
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

conversationRoutes.delete('/conversations/:id/share', async (c) => {
  const userId = c.get('userId')
  const conversationId = requiredId(c.req.param('id'))
  const shares = new ChatShareStore(c.env.DB, userId)
  await shares.deleteShare(conversationId, messageScope(askedMessageIds(scopeFromQuery(c.req.query('messageIds')))))
  return c.json({ ok: true })
})

conversationRoutes.post('/conversations/:id/fork', async (c) => {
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

conversationRoutes.patch('/conversations/:id', async (c) => {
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

/**
 * The questions a turn is waiting on.
 *
 * A pending question is a request the model made of the reader, so it is read from the row rather than
 * held in memory: a refresh, another tab, or a reconnect while the turn is still parked all find the same
 * question, and the answer route is the only thing that can move it.
 */
conversationRoutes.get('/conversations/:id/questions', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  return c.json({ questions: await s.pendingQuestions(id) })
})

conversationRoutes.post('/conversations/:id/questions/:questionId/answer', async (c) => {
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

conversationRoutes.post('/conversations/:id/questions/:questionId/cancel', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const questionId = requiredId(c.req.param('questionId'))
  const question = await s.getQuestion(questionId)
  if (!question || question.conversationId !== id) throw ApiError.notFound('Question not found')
  const cancelled = await s.cancelQuestion(questionId)
  if (!cancelled) throw ApiError.conflict('That question is no longer waiting for an answer.')
  return c.json({ question: cancelled })
})

/**
 * A short exchange that happened outside the thread — a Quick Ask answer — made into a real conversation.
 *
 * The rows are written here rather than replayed through the turn runner: the answer already exists, and
 * asking the model again would produce a different one and spend the reader's budget twice. `source` stays
 * chat, so a promoted exchange can be retried and continued like any other.
 */
conversationRoutes.post('/conversations/promote', async (c) => {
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

conversationRoutes.post('/conversations/:id/tags', async (c) => {  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const body = await readJson<{ tagId?: unknown }>(c, JSON_BODY_LIMITS.small)
  const tagId = requiredId(body.tagId)
  if (!(await s.knownTag(tagId))) throw ApiError.badRequest('Unknown tag.')
  await s.addConversationTag(id, tagId)
  return c.json({ ok: true })
})

conversationRoutes.delete('/conversations/:id/tags/:tagId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const tagId = requiredId(c.req.param('tagId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  await s.removeConversationTag(id, tagId)
  return c.json({ ok: true })
})

/**
 * The drafts a conversation keeps beside it.
 *
 * They hang off the conversation rather than off a message because the panel is a workspace for the
 * thread, not a property of one turn: a draft started from an answer is edited while the reader keeps
 * talking, and a draft is not a copy of the message it came from — the message stays what it was.
 *
 * The conversation is in every path so the store's own `user_id` filter and the conversation check
 * together bound what a foreign id could reach, the same pairing the answer-version routes use.
 */
conversationRoutes.get('/conversations/:id/branches', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const branches = await s.conversationBranches(id)
  if (!branches) throw ApiError.notFound('Conversation not found')
  return c.json(branches)
})

conversationRoutes.get('/conversations/:id/artifacts', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  return c.json({ artifacts: await s.listArtifacts(id) })
})

conversationRoutes.post('/conversations/:id/artifacts', async (c) => {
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

conversationRoutes.patch('/conversations/:id/artifacts/:artifactId', async (c) => {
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

conversationRoutes.get('/conversations/:id/artifacts/:artifactId/versions', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const artifactId = requiredId(c.req.param('artifactId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const artifact = await s.getArtifact(artifactId)
  if (!artifact || artifact.conversationId !== id) throw ApiError.notFound('Draft not found')
  return c.json({ versions: await s.listArtifactVersions(artifactId) })
})

conversationRoutes.get('/conversations/:id/artifacts/:artifactId/versions/:versionId', async (c) => {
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

conversationRoutes.post('/conversations/:id/artifacts/:artifactId/versions/:versionId/restore', async (c) => {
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

conversationRoutes.delete('/conversations/:id/artifacts/:artifactId', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const artifactId = requiredId(c.req.param('artifactId'))
  if (!(await s.getConversation(id))) throw ApiError.notFound('Conversation not found')
  const existing = await s.getArtifact(artifactId)
  if (!existing || existing.conversationId !== id) throw ApiError.notFound('Draft not found')
  await s.deleteArtifact(artifactId)
  return c.json({ ok: true })
})

conversationRoutes.delete('/conversations/:id', async (c) => {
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

conversationRoutes.delete('/conversations', async (c) => {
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
