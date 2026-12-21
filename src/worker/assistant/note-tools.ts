/** Note and vault retrieval tool definitions for the assistant. */
import { createMcpNote, editMcpNote, trashMcpNote, type McpWriteContext } from '../mcp/writes'
import { ToolError, type ToolContext, type ToolDefinition } from './tool-contract'
import { readMcpNote, searchMcpNotes } from '../mcp/retrieval'
import { embedQueryText, vectorNorm } from '../mcp/ai-search'
import { fuseNoteHits, noteVectorGate, recallNotesByVector, type NoteVectorGate, type NoteVectorRecall } from './semantic'
import { assertNoteReadable, noteTitleForLog, readableNoteIds, resolveNoteScope, type NoteScope } from './note-scope'
import { oneHopNeighbours } from './note-graph'
import { SCOPE_NOTE, countVaultNotes, folderSubtree, listVaultFolders, listVaultNotes, listVaultTags, matchVaultFolders, resolveVaultTag, type VaultFilter } from './vault'
import { tool } from './tool-kit'
/**
 * The folder and tag a question was narrowed to, as ids the SQL can use.
 *
 * A name the vault does not have is refused with what it does have, rather than passed through as a
 * filter that matches nothing: an empty listing reads to the model as "you have no such notes", which
 * is a different answer from "that folder is not one of yours", and only one of them is true.
 */
export async function vaultFilterFor(args: Record<string, unknown>, ctx: ToolContext): Promise<VaultFilter> {
  const filter: VaultFilter = {}
  const folderRef = typeof args.folder === 'string' ? args.folder.trim() : ''
  if (folderRef) {
    const matches = await matchVaultFolders(ctx.env.DB, ctx.store.userId, folderRef)
    if (!matches.length) throw new ToolError(`No folder matches "${folderRef.slice(0, 60)}". Call list_folders to see the folder names.`)
    if (matches.length > 1) {
      throw new ToolError(`Several folders match "${folderRef.slice(0, 60)}": ${matches.slice(0, 5).map((match) => match.label).join('; ')}. Give the full path.`)
    }
    filter.folderIds = await folderSubtree(ctx.env.DB, ctx.store.userId, matches[0]!.id)
  }
  const tagRef = typeof args.tag === 'string' ? args.tag.replace(/^#/, '').trim() : ''
  if (tagRef) {
    const tag = await resolveVaultTag(ctx.env.DB, ctx.store.userId, tagRef)
    if (!tag) throw new ToolError(`No tag matches "${tagRef.slice(0, 60)}". Call list_tags to see the tag names.`)
    filter.tagId = tag.id
  }
  return filter
}

/**
 * The tags a turn is pinned to, in the shape the note retriever can filter on.
 *
 * A scope keeps tags as ids — the shape its folder pins and its permission check use — while the
 * retriever narrows both of its lists by tag *name*: the keyword half turns `tags` into `tag:"…"` terms,
 * and both halves then apply `tagScopePredicate()` (`semanticWhere` in `../mcp/ai-search`), the app's one
 * spelling of a tag and its subtree, so the two lists the turn fuses are candidate sets for the same
 * question. Handing ids straight through is a filter no note can satisfy, so a pinned `#meeting` emptied
 * the keyword half and left the vector half answering alone: hits with nothing to say about why.
 *
 * One lookup, spread into both search calls, so the shape question has exactly one answer in this file.
 * A pinned id with no tag behind it is a tag the reader deleted: it cannot be named, and `readableNoteIds`
 * still refuses every note afterwards, so it drops out of the retrieval filter instead of being passed on
 * as a tag name no note carries.
 */
export async function tagSearchFilter(db: D1Database, userId: string, scope: NoteScope): Promise<{ tags?: string[] }> {
  const ids = [...scope.tagIds]
  if (!ids.length) return {}
  const placeholders = ids.map((_, index) => `?${index + 2}`).join(', ')
  const { results } = await db.prepare(
    `SELECT name FROM tags WHERE user_id = ?1 AND id IN (${placeholders})`,
  ).bind(userId, ...ids).all<{ name: string }>()
  const names = (results ?? []).map((row) => row.name)
  return names.length ? { tags: names } : {}
}

/**
 * How wide each half of a note search is looked over, and how many hits the model is finally handed.
 *
 * The keyword list is asked for more than the reader sees because fusion compares ranks: with eight of
 * each, a note that is third on one list and outside the other's top eight can never be seen to be the
 * better answer. The page that reaches the model stays at eight, which is what the turn's context budget
 * was measured against.
 */
export const NOTE_LEXICAL_CANDIDATES = 20

export const NOTE_VECTOR_CANDIDATES = 20

export const NOTE_RESULT_LIMIT = 8

/**
 * What this page of notes was matched with, in the sentence the model has to respect.
 *
 * A keyword page and a fused page are not the same evidence: only one of them can answer a question whose
 * words the notes never used. Left unsaid, the model reports "you have no note about sea locks" from a
 * list that never looked for the sense of it, and the reader has no way to know the difference.
 */
export function noteRetrievalNote(
  gate: NoteVectorGate,
  vector: NoteVectorRecall | null,
  keywordCount: number,
  meaningCount: number,
): string {
  if (meaningCount) {
    return `Retrieval: keyword matches and the reader's AI meaning index, merged by rank (reciprocal-rank fusion over ${keywordCount} keyword hits and ${meaningCount} meaning hits). Each hit says which list it came from.`
  }
  if (vector?.failed) {
    return `Retrieval: keyword matches only — the meaning search failed (${vector.failed}), so nothing here was found by sense. Do not claim the notebook holds no matching note.`
  }
  if (gate.skip === 'no_ai_binding') {
    return 'Retrieval: keyword matches only — this deployment has no AI binding, so the meaning index cannot be read at all.'
  }
  if (gate.skip === 'index_off') {
    return "Retrieval: keyword matches only — the reader has not switched on AI semantic search for their notes, so meaning was never searched. Say so when the question asks for something the notes describe in other words."
  }
  if (gate.skip === 'cap_reached') {
    return "Retrieval: keyword matches only — the account's daily AI embedding allowance is spent, so the meaning index was skipped for this turn."
  }
  return 'Retrieval: keyword matches only — the meaning index was searched and found nothing close enough to this question.'
}

export const NOTE_TOOLS: ToolDefinition[] = [
  tool({
    name: 'search_notes',
    permission: 'read',
    maxCallsPerTurn: 3,
    description: 'Search the reader\'s notes. Matches the words the reader typed always, and also their AI meaning index when they have switched it on: the `retrieval` field says which of the two ran, and each hit says whether it was found by keyword, by meaning, or by both. Returns titles, ids and short excerpts, plus the notes one link away from the best hits — read those when the question is about what a note refers to.',
    fields: { query: { type: 'string', minLength: 1, maxLength: 200 } },
    async run(args, ctx) {
      const query = String(args.query)
      const scope = await ctx.noteScope()
      const gate = await noteVectorGate(ctx.store, ctx.env, ctx.settings)
      // Tags narrow the search itself; the folder scope still filters the hits below, so a turn that asked
      // for `#meeting` cannot reach an untagged note by naming it exactly.
      const tagFilter = await tagSearchFilter(ctx.env.DB, ctx.store.userId, scope)
      // The fusion is done here rather than asked of the MCP retriever's `auto` mode, because that path
      // folds a failed embedding into the same lexical answer it gives when the index is simply off — and
      // "meaning was searched and broke" and "meaning is not switched on" are two different things to tell
      // a reader, only one of which they can act on.
      const [lexical, vector] = await Promise.all([
        searchMcpNotes(ctx.env, ctx.store.userId, ctx.origin, ctx.ftsEnabled, {
          query,
          limit: NOTE_LEXICAL_CANDIDATES,
          mode: 'lexical',
          ...tagFilter,
        }),
        gate.hybrid ? recallNotesByVector(ctx.store, ctx.env, query) : Promise.resolve(null),
      ])
      const keywordHits = lexical.results.map((hit) => ({ id: hit.id, title: hit.title, snippet: hit.snippet }))
      // A failed or empty meaning list leaves the keyword page standing on its own: the reader keeps the
      // answer they were already getting, and is told it is the narrower one.
      const meaningHits = vector && !vector.failed ? vector.hits.slice(0, NOTE_VECTOR_CANDIDATES) : []
      const fused = fuseNoteHits(keywordHits, meaningHits)
      const allowed = await readableNoteIds(ctx.env.DB, ctx.store.userId, fused.map((hit) => hit.id), scope)
      const hits = fused.filter((hit) => allowed.has(hit.id)).slice(0, NOTE_RESULT_LIMIT)
      // The vault's knowledge is mostly in its links: the page that says "see [[the plan]]" answers a
      // question about the plan without mentioning it. One hop from the best hits, titles only — a
      // neighbour is an invitation to read it, not a second copy of its text.
      const related = await oneHopNeighbours(ctx.env.DB, ctx.store.userId, hits.map((hit) => hit.id), scope)
      return {
        results: hits.map((hit) => ({
          id: hit.id,
          title: hit.title,
          excerpt: hit.excerpt.slice(0, 400),
          source: hit.source,
        })),
        retrieval: meaningHits.length ? 'hybrid' : 'lexical',
        retrieval_note: noteRetrievalNote(gate, vector, keywordHits.length, meaningHits.length),
        ...(related.length
          ? {
              related: related.map((entry) => ({
                id: entry.id,
                title: entry.title,
                via: entry.via,
                direction: entry.direction,
              })),
            }
          : {}),
        ...(scope.restricted ? { scope: SCOPE_NOTE } : {}),
      }
    },
  }),
  tool({
    name: 'search_knowledge',
    permission: 'read',
    maxCallsPerTurn: 3,
    description: 'Search one named knowledge base. Use it when the reader named a collection (for example "my research notes") or when you need to keep an answer inside one; the description of each knowledge base says what it holds. The search is keyword plus meaning, limited to the folders that knowledge base allows. Without a knowledge base, use search_notes for the whole notebook.',
    fields: {
      query: { type: 'string', minLength: 1, maxLength: 200, description: 'What to look for, in the reader\'s own words.' },
      knowledge_base: { type: 'string', minLength: 1, maxLength: 120, description: 'The knowledge base name (or its id). Ask for the list if you do not know which one fits.' },
    },
    async run(args, ctx) {
      const query = String(args.query)
      const ref = String(args.knowledge_base).trim()
      const linked = ctx.knowledgeBaseIds ?? []
      const knowledgeBase = (await ctx.store.getKnowledgeBase(ref)) ?? (await ctx.store.findKnowledgeBaseByName(ref))
      const allowed = async (entry: { id: string }) => !linked.length || linked.includes(entry.id)
      if (!knowledgeBase || !(await allowed(knowledgeBase))) {
        // A base outside the Agent's own list is answered the same way as one that does not exist: the
        // Agent cannot reach it, and naming the real list is what lets the model choose correctly.
        const available = (await ctx.store.listKnowledgeBases()).filter((entry) => !linked.length || linked.includes(entry.id))
        return {
          error: `There is no knowledge base named "${ref}" available to this assistant.`,
          knowledge_bases: available.map((entry) => ({ name: entry.name, description: entry.description })),
        }
      }
      const turnScope = await ctx.noteScope()
      const kbScope = await resolveNoteScope(ctx.env.DB, ctx.store.userId, knowledgeBase.includeScope, {
        excludeFolderIds: knowledgeBase.excludeScope,
      })
      const found = await searchMcpNotes(ctx.env, ctx.store.userId, ctx.origin, ctx.ftsEnabled, {
        query,
        limit: 20,
        mode: 'hybrid',
        semanticTopK: ctx.settings.semanticTopK,
        semanticScoreFloor: ctx.settings.semanticScoreFloor,
      })
      const ids = found.results.map((hit) => hit.id)
      const turnAllowed = await readableNoteIds(ctx.env.DB, ctx.store.userId, ids, turnScope)
      const kbAllowed = await readableNoteIds(ctx.env.DB, ctx.store.userId, ids, kbScope)
      const hits = found.results
        .filter((hit) => turnAllowed.has(hit.id) && kbAllowed.has(hit.id))
        .slice(0, 10)
      const readers = knowledgeBase.includeScope.length === 0 && ctx.env.AI
        ? await (async () => {
            const queryVector = await embedQueryText(ctx.env.AI!, query)
            return ctx.store.searchReaderChunks(queryVector, vectorNorm(queryVector), 5)
          })().catch(() => [])
        : []
      return {
        knowledge_base: { name: knowledgeBase.name, description: knowledgeBase.description },
        results: hits.map((hit) => ({ id: hit.id, title: hit.title, excerpt: hit.snippet.slice(0, 240), via: hit.source })),
        ...(readers.length ? { book_pages: readers.map((hit) => ({ book_id: hit.bookId, title: hit.title, page: hit.page, excerpt: hit.text.slice(0, 240) })) } : {}),
        ...(hits.length || readers.length ? {} : { note: 'Nothing inside this knowledge base matched. Say so rather than widening to the whole notebook unless the reader asks.' }),
      }
    },
  }),
  tool({
    name: 'list_notes',
    permission: 'read',
    maxCallsPerTurn: 4,
    description: 'List the reader\'s notes, newest first, with the folder and tags each one carries. Use it to answer how much the notebook holds, what is inside a folder, or which note a title refers to; `search_notes` is for reading what the notes say about a topic.',
    fields: {
      view: { type: 'string', enum: ['recent', 'starred', 'archived'], description: "Which notes: 'recent' (default), 'starred' for the reader's favourites, 'archived' for the ones they filed away.", optional: true },
      folder: { type: 'string', description: 'Folder name or full path to list inside, subfolders included.', maxLength: 200, optional: true },
      tag: { type: 'string', description: 'Tag name to list inside.', maxLength: 200, optional: true },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many notes to return. Defaults to 20.', optional: true },
    },
    async run(args, ctx) {
      const listing = await listVaultNotes(ctx.env.DB, ctx.store.userId, await ctx.noteScope(), {
        view: args.view as 'recent' | 'starred' | 'archived' | undefined,
        ...(await vaultFilterFor(args, ctx)),
        limit: typeof args.limit === 'number' ? args.limit : undefined,
      })
      return {
        total: listing.total,
        returned: listing.notes.length,
        notes: listing.notes.map((note) => ({
          id: note.id,
          title: note.title,
          folder: note.folder,
          tags: note.tags,
          updated_at: new Date(note.updatedAt).toISOString(),
          ...(note.excerpt ? { excerpt: note.excerpt } : {}),
        })),
        ...(listing.total > listing.notes.length ? { note: 'More notes match than are listed; raise limit or narrow the question.' } : {}),
        ...(listing.scopeLimited ? { scope: SCOPE_NOTE } : {}),
      }
    },
  }),
  tool({
    name: 'count_notes',
    permission: 'read',
    maxCallsPerTurn: 3,
    description: 'Count the reader\'s notes and say where they sit: the total, the folders holding the most, and the tags in use. Use this whenever the question is about how many notes there are.',
    fields: {
      folder: { type: 'string', description: 'Count inside this folder and its subfolders.', maxLength: 200, optional: true },
      tag: { type: 'string', description: 'Count notes carrying this tag.', maxLength: 200, optional: true },
    },
    async run(args, ctx) {
      const counts = await countVaultNotes(ctx.env.DB, ctx.store.userId, await ctx.noteScope(), await vaultFilterFor(args, ctx))
      return {
        total: counts.total,
        starred: counts.starred,
        archived: counts.archived,
        by_folder: counts.folders,
        by_tag: counts.tags,
        ...(counts.scopeLimited ? { scope: SCOPE_NOTE } : {}),
      }
    },
  }),
  tool({
    name: 'list_folders',
    permission: 'read',
    maxCallsPerTurn: 2,
    description: 'List the reader\'s notebook folders, with how many notes each holds directly. Use it to name a folder correctly before asking about its contents.',
    fields: {},
    async run(_args, ctx) {
      return { folders: await listVaultFolders(ctx.env.DB, ctx.store.userId, await ctx.noteScope()) }
    },
  }),
  tool({
    name: 'list_tags',
    permission: 'read',
    maxCallsPerTurn: 2,
    description: 'List the tags the reader\'s notes carry, most used first. Use it to name a tag correctly before asking about its notes.',
    fields: {},
    async run(_args, ctx) {
      return { tags: await listVaultTags(ctx.env.DB, ctx.store.userId, await ctx.noteScope()) }
    },
  }),
  tool({
    name: 'read_note',
    permission: 'read',
    maxCallsPerTurn: 3,
    description: 'Read a note by id.',
    fields: { id: { type: 'string', minLength: 1, maxLength: 26 } },
    async run(args, ctx) {
      const id = String(args.id)
      await assertNoteReadable(ctx.env.DB, ctx.store.userId, id, await ctx.noteScope())
      const note = await readMcpNote(ctx.env.DB, ctx.store.userId, ctx.origin, { noteId: id, maxChars: 8000 })
      return note
    },
  }),
  tool({
    name: 'create_note',
    permission: 'write',
    maxCallsPerTurn: 3,
    description: 'Save a Markdown note in the reader\'s vault (an idea, meeting notes, reference material).',
    fields: {
      title: { type: 'string', minLength: 1, maxLength: 300 },
      content: { type: 'string', maxLength: 20_000 },
    },
    async run(args, ctx) {
      const writeContext = requireWriteContext(ctx)
      const note = await createMcpNote(writeContext, {
        operationId: ctx.callId ?? 'assistant',
        title: String(args.title).slice(0, 300),
        content: String(args.content ?? ''),
      })
      await ctx.store.recordActivity('note.created', note.title)
      await noteWritten(ctx, note.id)
      return { created: { id: note.id, title: note.title } }
    },
  }),
  tool({
    name: 'update_note',
    permission: 'write',
    maxCallsPerTurn: 3,
    description: 'Replace a note\'s body, or append to it. Prefer append: replacing discards what the reader wrote.',
    fields: {
      id: { type: 'string', minLength: 1, maxLength: 26 },
      content: { type: 'string', maxLength: 20_000, optional: true },
      append: { type: 'string', maxLength: 10_000, optional: true },
      title: { type: 'string', minLength: 1, maxLength: 300, optional: true },
    },
    async run(args, ctx) {
      const id = String(args.id)
      // Both body fields are optional in the schema, so a call that names neither would otherwise replace
      // the body with the empty string. A title by itself is not permission to erase what is under it.
      if (typeof args.content !== 'string' && typeof args.append !== 'string') {
        throw new ToolError('update_note needs `content` (the new body) or `append` (text to add); a title alone cannot replace the body.')
      }
      await assertNoteReadable(ctx.env.DB, ctx.store.userId, id, await ctx.noteScope())
      const writeContext = requireWriteContext(ctx)
      if (typeof args.append === 'string') {
        const note = await editMcpNote(writeContext, {
          operationId: ctx.callId ?? 'assistant',
          noteId: id,
          expectedRev: await currentNoteRev(ctx, id),
          operation: 'append',
          text: `\n\n${args.append}`,
        })
        await noteWritten(ctx, note.id)
        return { updated: { id: note.id, title: note.title } }
      }
      const note = await editMcpNote(writeContext, {
        operationId: ctx.callId ?? 'assistant',
        noteId: id,
        expectedRev: await currentNoteRev(ctx, id),
        // `replace` is a passage swap and refuses without `old_text`; the whole body is `replace_all`.
        operation: 'replace_all',
        text: String(args.content ?? ''),
        ...(typeof args.title === 'string' ? { title: args.title } : {}),
      })
      await noteWritten(ctx, note.id)
      return { updated: { id: note.id, title: note.title } }
    },
  }),
  tool({
    name: 'delete_note',
    permission: 'destructive',
    maxCallsPerTurn: 2,
    description: 'Propose moving a note to the trash. Nothing is removed until the reader approves it.',
    fields: { id: { type: 'string', minLength: 1, maxLength: 26 } },
    async prepare(args, ctx) {
      const id = String(args.id)
      await assertNoteReadable(ctx.env.DB, ctx.store.userId, id, await ctx.noteScope())
      return { targetId: id, targetLabel: await noteTitleForLog(ctx.env.DB, ctx.store.userId, id) }
    },
    async commit(targetId, ctx) {
      const writeContext = requireWriteContext(ctx)
      await trashMcpNote(writeContext, {
        operationId: ctx.callId ?? 'assistant',
        noteId: targetId,
        expectedRev: await currentNoteRev(ctx, targetId),
      })
      await ctx.store.recordActivity('note.trashed', targetId)
    },
  }),
]

// ------------------------------------------------------------- note plumbing

/**
 * Leave a mark on the note that says which conversation wrote it.
 *
 * The notebook's backlink panel is built from `[[links]]` inside note text, so a note the assistant
 * wrote has no backlinks at all — nothing points at it, because a conversation is not a note. This is
 * what lets the note say where it came from.
 *
 * Best-effort on purpose: the note is already written and stored by the time this runs, and a failure
 * here would report the whole call as failed for something the reader can neither see nor act on. The
 * loss is one backlink, and it is logged rather than swallowed.
 */
export async function noteWritten(ctx: ToolContext, noteId: string): Promise<void> {
  if (!ctx.conversationId) return
  try {
    await ctx.store.recordNoteWrite(noteId, ctx.conversationId)
  } catch (error) {
    console.warn('[inkstone] note origin not recorded:', error instanceof Error ? error.message : error)
  }
}

export function requireWriteContext(ctx: ToolContext): McpWriteContext {
  if (!ctx.writeContext) throw new ToolError('Note writing is not available in this run.')
  return ctx.writeContext
}

export async function currentNoteRev(ctx: ToolContext, id: string): Promise<number> {
  const row = await ctx.env.DB.prepare(`SELECT rev FROM notes WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`)
    .bind(ctx.store.userId, id).first<{ rev: number }>()
  if (!row) throw new ToolError('Note not found.')
  return row.rev
}
