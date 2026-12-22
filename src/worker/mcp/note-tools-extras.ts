/** MCP note, folder, tag, attachment, and share tool registration. */
import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'

import { MCP_SCOPES } from './settings'
import { exploreMcpGraph, getMcpShare, getMcpNoteProperties, listMcpBackupRuns, listMcpAttachments, readMcpAttachment, queryMcpNoteProperties, revokeMcpShare, runMcpBackup, uploadMcpAttachment, deleteMcpAttachment, updateMcpNoteProperties, createMcpShare } from './library'

import { customTool, expectedRev, generalOutputSchema, noteId, noteResult, operationId, readOnlyAnnotations, writeAnnotations, writeTool } from './server-support'
import type { InkstoneMcpServerOptions } from './server-support'
import type { LibraryContext } from './mcp-library-types'

export function registerNoteExtraTools(server: McpServer, options: InkstoneMcpServerOptions, library: LibraryContext): void {
server.registerTool(
    'explore_note_graph',
    {
      title: 'Explore note graph',
      description: 'Explore a bounded two-way link graph from one note, limited to three hops and 100 nodes.',
      inputSchema: z.object({
        note_id: noteId,
        depth: z.number().int().min(1).max(3).default(2),
        max_nodes: z.number().int().min(2).max(100).default(60),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ note_id, depth, max_nodes }, ctx) => customTool(ctx, options, () => exploreMcpGraph(
      options.env.DB,
      options.auth.userId,
      options.origin,
      note_id,
      depth,
      max_nodes,
    )),
  )

server.registerTool(
    'list_backup_runs',
    {
      title: 'List backup runs',
      description: 'List recent backup outcomes without exposing backup credentials or configuration secrets.',
      inputSchema: z.object({ limit: z.number().int().min(1).max(20).default(10) }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ limit }, ctx) => customTool(ctx, options, () => listMcpBackupRuns(
      options.env.DB,
      options.auth.userId,
      limit,
    )),
  )

server.registerTool(
    'list_attachments',
    {
      title: 'List attachments',
      description: 'List bounded private attachment metadata, optionally for one note. Continue with the returned opaque cursor; legacy numeric offsets remain accepted. Encrypted note attachments are omitted.',
      inputSchema: z.object({
        note_id: noteId.optional(),
        limit: z.number().int().min(1).max(50).default(20),
        cursor: z.union([z.number().int().nonnegative(), z.string().max(96)]).optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => customTool(ctx, options, () => listMcpAttachments(
      options.env.DB,
      options.auth.userId,
      { noteId: input.note_id, limit: input.limit, cursor: input.cursor },
    )),
  )

server.registerTool(
    'read_attachment',
    {
      title: 'Read attachment chunk',
      description: 'Read a bounded base64 chunk of one private attachment with cursor continuation. Encrypted note attachments are refused because their keys exist only in an unlocked browser session.',
      inputSchema: z.object({
        attachment_id: noteId,
        cursor: z.number().int().nonnegative().optional(),
        max_bytes: z.number().int().min(1024).max(1024 * 1024).default(256 * 1024),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => customTool(ctx, options, () => readMcpAttachment(options.env, options.auth.userId, {
      attachmentId: input.attachment_id,
      cursor: input.cursor,
      maxBytes: input.max_bytes,
    })),
  )

server.registerTool(
    'upload_attachment',
    {
      title: 'Upload attachment',
      description: 'Upload one base64-encoded private attachment using the configured storage and account quota.',
      inputSchema: z.object({
        operation_id: operationId,
        attachment_id: noteId.optional(),
        note_id: noteId.nullable().optional(),
        filename: z.string().trim().min(1).max(180),
        mime: z.string().trim().min(1).max(255),
        data: z.string().min(1).max(36_000_000),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(true),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.write, () => uploadMcpAttachment(library, {
      operationId: input.operation_id,
      attachmentId: input.attachment_id,
      noteId: input.note_id,
      filename: input.filename,
      mime: input.mime,
      base64: input.data,
    })),
  )

server.registerTool(
    'delete_attachment',
    {
      title: 'Delete attachment',
      description: 'Delete one explicitly identified private attachment and queue its stored bytes for cleanup.',
      inputSchema: z.object({ operation_id: operationId, attachment_id: noteId }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(true), destructiveHint: true },
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.write, () => deleteMcpAttachment(library, {
      operationId: input.operation_id,
      attachmentId: input.attachment_id,
    })),
  )

server.registerTool(
    'run_backup',
    {
      title: 'Run backup',
      description: 'Run already configured backup targets without revealing or changing their credentials.',
      inputSchema: z.object({
        operation_id: operationId,
        target_ids: z.array(noteId).max(12).optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(true),
    },
    async ({ operation_id, target_ids }, ctx) => writeTool(ctx, options, MCP_SCOPES.write, () => runMcpBackup(
      library,
      operation_id,
      target_ids,
    )),
  )

server.registerTool(
    'get_note_share',
    {
      title: 'Get note share',
      description: 'Inspect the current public-share state of one private note without reading any password hash.',
      inputSchema: z.object({ note_id: noteId }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ note_id }, ctx) => customTool(ctx, options, () => getMcpShare(
      options.env.DB,
      options.auth.userId,
      options.origin,
      note_id,
    )),
  )

server.registerTool(
    'get_note_properties',
    {
      title: 'Get note properties',
      description: 'Read the typed YAML Front Matter properties and current revision of one note.',
      inputSchema: z.object({ note_id: noteId }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ note_id }, ctx) => customTool(ctx, options, () => getMcpNoteProperties(
      options.env.DB,
      options.auth.userId,
      note_id,
    )),
  )

server.registerTool(
    'update_note_properties',
    {
      title: 'Update note properties',
      description: 'Merge or replace typed YAML Front Matter while preserving Markdown as the source of truth.',
      inputSchema: z.object({
        operation_id: operationId,
        note_id: noteId,
        expected_rev: expectedRev,
        mode: z.enum(['merge', 'replace']).default('merge'),
        properties: z.record(z.string().min(1).max(120), z.unknown()),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(true),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.write, async () => noteResult(
      await updateMcpNoteProperties(library, {
        operationId: input.operation_id,
        noteId: input.note_id,
        expectedRev: input.expected_rev,
        mode: input.mode,
        properties: input.properties,
      }),
      options.origin,
    )),
  )

server.registerTool(
    'query_note_properties',
    {
      title: 'Query note properties',
      description: 'Run a bounded lightweight Bases-style query over typed YAML Front Matter properties.',
      inputSchema: z.object({
        conditions: z.array(z.object({
          key: z.string().trim().min(1).max(120),
          operator: z.enum(['exists', 'equals', 'contains']),
          value: z.unknown().optional(),
        })).min(1).max(8),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => customTool(ctx, options, () => queryMcpNoteProperties(
      options.env.DB,
      options.auth.userId,
      input,
    )),
  )

server.registerTool(
    'create_note_share',
    {
      title: 'Create note share',
      description: 'Create or update a public note link with an optional password and bounded expiration.',
      inputSchema: z.object({
        operation_id: operationId,
        note_id: noteId,
        password: z.string().min(4).max(128).nullable().optional(),
        expires_in_seconds: z.number().int().min(0).max(365 * 24 * 60 * 60).nullable().optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(true),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.write, () => createMcpShare(library, {
      operationId: input.operation_id,
      noteId: input.note_id,
      password: input.password,
      expiresIn: input.expires_in_seconds === null || input.expires_in_seconds === undefined
        ? input.expires_in_seconds
        : input.expires_in_seconds * 1000,
    })),
  )

server.registerTool(
    'revoke_note_share',
    {
      title: 'Revoke note share',
      description: 'Revoke the public link for one explicitly identified note.',
      inputSchema: z.object({ operation_id: operationId, note_id: noteId }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(true), destructiveHint: true },
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.write, () => revokeMcpShare(library, {
      operationId: input.operation_id,
      noteId: input.note_id,
    })),
  )
}
