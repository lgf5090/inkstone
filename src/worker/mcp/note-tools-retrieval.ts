/** MCP note, folder, tag, attachment and share tool registrations. */
import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { fetchMcpNote, getMcpNoteContext, listMcpFolders, listMcpNotes, listMcpTags, readMcpNote, searchMcpNotes } from './retrieval'
import { MCP_SCOPES } from './settings'

import { customTool, generalOutputSchema, noteId, readOnlyAnnotations, requireScope, safeTool, structured } from './server-support'
import type { InkstoneMcpServerOptions } from './server-support'

export function registerNoteRetrievalTools(server: McpServer, options: InkstoneMcpServerOptions): void {
server.registerTool(
    'search',
    {
      title: 'Search Inkstone',
      description: 'Search private Inkstone notes by keyword and meaning. Returns citation-ready note ids, titles, and absolute URLs, and says which half produced them: `mode` names the half the hits came from, `semantic_status` is `not_requested` (meaning was never asked for), `matched` (the meaning index answered with hits), `searched_no_match` (it answered with none — that is an answer about the notes, not a failure) or `unanswered` (it could not be asked at all, so the hits are keyword-only). When `notice` is not null, read it: the page is narrower than the request was, and `mode: \'lexical\'` beside `semantic_status: \'unanswered\'` never means "no note matches".',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(512),
        mode: z.enum(['auto', 'lexical', 'semantic', 'hybrid']).default('auto')
          .describe('auto: hybrid when AI semantic search is enabled, else keyword search; lexical: keyword only; semantic: meaning only; hybrid: both merged'),
      }),
      outputSchema: z.object({
        results: z.array(z.object({ id: z.string(), title: z.string(), url: z.string().url() })),
        mode: z.enum(['lexical', 'semantic', 'hybrid'])
          .describe('the half the returned hits came from; a keyword page handed to a reader who asked for meaning says lexical'),
        semantic_status: z.enum(['not_requested', 'matched', 'searched_no_match', 'unanswered'])
          .describe('what the meaning index did: never asked, answered with hits, answered that nothing was close, or refused to answer at all'),
        notice: z.string().nullable()
          .describe('null when the page is as wide as the request; otherwise the reason it is narrower, to be repeated rather than glossed over'),
      }),
      annotations: readOnlyAnnotations(),
    },
    async ({ query, mode }, ctx) => safeTool(async () => {
      requireScope(ctx, options.auth, MCP_SCOPES.read)
      const found = await searchMcpNotes(
        options.env,
        options.auth.userId,
        options.origin,
        options.ftsEnabled,
        { query, limit: 8, mode },
        options.executionCtx,
      )
      const value = {
        results: found.results.map(({ id, title, url }) => ({ id, title, url })),
        mode: found.mode,
        // The two state fields go out with the page: a client that cannot see which half answered has to
        // guess from `mode` alone, and `mode: 'lexical'` looks identical whether the index refused or was
        // never asked.
        semantic_status: found.semantic_status,
        notice: found.notice,
      }
      return structured(value)
    }),
  )

server.registerTool(
    'fetch',
    {
      title: 'Fetch Inkstone note',
      description: 'Fetch one private note by id returned from search. Long notes are bounded and include a cursor for read_note.',
      inputSchema: z.object({ id: z.string().min(1).max(256) }),
      outputSchema: z.object({
        id: z.string(),
        title: z.string(),
        text: z.string(),
        url: z.string().url(),
        metadata: z.record(z.string(), z.unknown()),
      }),
      annotations: readOnlyAnnotations(),
    },
    async ({ id }, ctx) => safeTool(async () => {
      requireScope(ctx, options.auth, MCP_SCOPES.read)
      return structured(await fetchMcpNote(options.env.DB, options.auth.userId, options.origin, id))
    }),
  )

server.registerTool(
    'search_notes',
    {
      title: 'Advanced note search',
      description: 'Search notes with tag, folder, starred, and archive filters; optionally combines keyword and AI semantic search.',
      inputSchema: z.object({
        query: z.string().trim().min(1).max(512),
        limit: z.number().int().min(1).max(20).default(10),
        tags: z.array(z.string().trim().min(1).max(60)).max(8).optional(),
        folder: z.string().trim().min(1).max(120).optional(),
        starred: z.boolean().optional(),
        archived: z.boolean().optional(),
        mode: z.enum(['auto', 'lexical', 'semantic', 'hybrid']).default('auto')
          .describe('auto: hybrid when AI semantic search is enabled, else keyword search; lexical: keyword only; semantic: meaning only; hybrid: both merged'),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => customTool(ctx, options, async () => searchMcpNotes(
      options.env,
      options.auth.userId,
      options.origin,
      options.ftsEnabled,
      input,
      options.executionCtx,
    )),
  )

server.registerTool(
    'list_notes',
    {
      title: 'List notes',
      description: 'List a small, paginated set of recent, starred, archived, or trashed notes. Prefer search_notes for targeted retrieval.',
      inputSchema: z.object({
        view: z.enum(['all', 'recent', 'starred', 'archived', 'trash']).default('recent'),
        limit: z.number().int().min(1).max(50).default(20),
        cursor: z.string().max(64).optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => customTool(ctx, options, () => listMcpNotes(
      options.env.DB,
      options.auth.userId,
      options.origin,
      input,
    )),
  )

server.registerTool(
    'read_note',
    {
      title: 'Read note range or section',
      description: 'Read a bounded range, named Markdown section, or cursor continuation without dumping a large note into context.',
      inputSchema: z.object({
        note_id: noteId,
        section: z.string().trim().min(1).max(300).optional(),
        cursor: z.string().max(32).optional(),
        max_chars: z.number().int().min(1_000).max(40_000).default(12_000),
        start_line: z.number().int().positive().optional(),
        end_line: z.number().int().positive().optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => customTool(ctx, options, () => readMcpNote(
      options.env.DB,
      options.auth.userId,
      options.origin,
      {
        noteId: input.note_id,
        section: input.section,
        cursor: input.cursor,
        maxChars: input.max_chars,
        startLine: input.start_line,
        endLine: input.end_line,
      },
    )),
  )

server.registerTool(
    'get_note_context',
    {
      title: 'Get note context',
      description: 'Return a note outline plus bounded outgoing links and backlinks. Follows only one graph hop.',
      inputSchema: z.object({
        note_id: noteId,
        limit: z.number().int().min(1).max(30).default(20),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ note_id, limit }, ctx) => customTool(ctx, options, () => getMcpNoteContext(
      options.env.DB,
      options.auth.userId,
      options.origin,
      note_id,
      limit,
    )),
  )

server.registerTool(
    'list_folders',
    {
      title: 'List folders',
      description: 'List the authenticated user’s folder ids, hierarchy paths, and note counts for organizing notes.',
      inputSchema: z.object({}),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (_input, ctx) => customTool(ctx, options, () => listMcpFolders(options.env.DB, options.auth.userId)),
  )

server.registerTool(
    'list_tags',
    {
      title: 'List tags',
      description: 'List private tag names and usage counts for search and organization.',
      inputSchema: z.object({ limit: z.number().int().min(1).max(200).default(100) }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ limit }, ctx) => customTool(ctx, options, () => listMcpTags(options.env.DB, options.auth.userId, limit)),
  )
}
