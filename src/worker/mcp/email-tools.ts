/** MCP email list, read, draft, send, and move tool registration. */
import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { MCP_SCOPES } from './settings'
import { createMcpEmailDraft, deleteMcpEmail, draftMcpEmailReply, getMcpEmail, getMcpEmailThread, listMcpEmailAccounts, listMcpEmailMessages, markMcpEmailRead, moveMcpEmail, searchMcpEmailMessages, sendMcpEmail, sendMcpEmailReply, updateMcpEmailDraft } from './email'
import { runIdempotent } from './operations'
import { assertConfirmedSend, emailBody, emailFolder, emailMessageId, emailSubject, emailToolContext, generalOutputSchema, mailboxId, operationId, readOnlyAnnotations, readTool, requireEmailTrash, writeAnnotations, writeTool } from './server-support'
import type { InkstoneMcpServerOptions } from './server-support'
export function registerEmailTools(server: McpServer, options: InkstoneMcpServerOptions): void {
  server.registerTool(
    'email_list_accounts',
    {
      title: 'List mailboxes',
      description: 'List the owner\'s email mailboxes with the id and address another email tool names. Requires email:read.',
      inputSchema: z.object({}),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (_input, ctx) => readTool(ctx, options, MCP_SCOPES.emailRead, async () => ({
      accounts: await listMcpEmailAccounts(emailToolContext(options)),
    })),
  )

  server.registerTool(
    'email_list',
    {
      title: 'List email',
      description: 'List messages in one mailbox folder, newest first; folder trash lists trashed messages with deleted_at. Use email_get for a body and email_thread for a conversation. Requires email:read.',
      inputSchema: z.object({
        account_id: mailboxId,
        folder: emailFolder.default('inbox').describe('Folder id or name: inbox, sent, draft, archive, trash, spam, or a folder the reader made'),
        limit: z.number().int().min(1).max(100).default(25),
        page: z.number().int().min(1).max(1_000).default(1),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => readTool(ctx, options, MCP_SCOPES.emailRead, async () => ({
      emails: await listMcpEmailMessages(emailToolContext(options), {
        accountId: input.account_id,
        folder: input.folder,
        limit: input.limit,
        page: input.page,
      }),
    })),
  )

  server.registerTool(
    'email_get',
    {
      title: 'Read email',
      description: 'Read one email with its full body, headers, and attachment metadata, including a message in Trash (deleted_at is set until restored). Attachment contents are not returned. Requires email:read.',
      inputSchema: z.object({ account_id: mailboxId, email_id: emailMessageId }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ account_id, email_id }, ctx) => readTool(ctx, options, MCP_SCOPES.emailRead, async () => ({
      email: await getMcpEmail(emailToolContext(options), { accountId: account_id, emailId: email_id }),
    })),
  )

  server.registerTool(
    'email_thread',
    {
      title: 'Read email thread',
      description: 'Read every message in one conversation, oldest first, including messages currently in Trash. Requires email:read.',
      inputSchema: z.object({
        account_id: mailboxId,
        thread_id: z.string().trim().min(1).max(128),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async ({ account_id, thread_id }, ctx) => readTool(ctx, options, MCP_SCOPES.emailRead, () => getMcpEmailThread(
      emailToolContext(options),
      { accountId: account_id, threadId: thread_id },
    )),
  )

  server.registerTool(
    'email_search',
    {
      title: 'Search email',
      description: 'Search one mailbox by subject, body, sender, or recipient. Returns message metadata rather than full bodies. Requires email:read.',
      inputSchema: z.object({
        account_id: mailboxId,
        query: z.string().trim().min(1).max(500),
        folder: emailFolder.optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: readOnlyAnnotations(),
    },
    async (input, ctx) => readTool(ctx, options, MCP_SCOPES.emailRead, async () => ({
      emails: await searchMcpEmailMessages(emailToolContext(options), {
        accountId: input.account_id,
        query: input.query,
        folder: input.folder,
      }),
    })),
  )

  server.registerTool(
    'email_draft_reply',
    {
      title: 'Draft email reply',
      description: 'Save a reply draft with the original quoted below the new text. This never sends; the reader reviews it in Drafts. Requires email:write.',
      inputSchema: z.object({
        account_id: mailboxId,
        email_id: emailMessageId.describe('The email being replied to'),
        to: z.string().trim().min(3).max(320),
        subject: emailSubject,
        body: emailBody.describe('Plain text; no HTML and no commentary about the assistant'),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.emailWrite, async () => ({
      status: 'draft_saved',
      draft: await draftMcpEmailReply(emailToolContext(options), {
        accountId: input.account_id,
        emailId: input.email_id,
        to: input.to,
        subject: input.subject,
        body: input.body,
      }),
    })),
  )

  server.registerTool(
    'email_create_draft',
    {
      title: 'Create email draft',
      description: 'Save a new message in Drafts. This never sends. Requires email:write.',
      inputSchema: z.object({
        account_id: mailboxId,
        to: z.string().trim().min(3).max(320),
        subject: emailSubject,
        body: emailBody.describe('Plain text; no HTML and no commentary about the assistant'),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.emailWrite, async () => ({
      status: 'draft_saved',
      draft: await createMcpEmailDraft(emailToolContext(options), {
        accountId: input.account_id,
        to: input.to,
        subject: input.subject,
        body: input.body,
      }),
    })),
  )

  server.registerTool(
    'email_update_draft',
    {
      title: 'Update email draft',
      description: 'Change the recipient, subject, or plain-text body of one saved draft. This never sends. Requires email:write.',
      inputSchema: z.object({
        account_id: mailboxId,
        draft_id: emailMessageId,
        to: z.string().trim().min(3).max(320).optional(),
        subject: emailSubject.optional(),
        body: emailBody.optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.emailWrite, async () => ({
      status: 'draft_saved',
      draft: await updateMcpEmailDraft(emailToolContext(options), {
        accountId: input.account_id,
        draftId: input.draft_id,
        to: input.to,
        subject: input.subject,
        body: input.body,
      }),
    })),
  )

  server.registerTool(
    'email_delete',
    {
      title: 'Delete email',
      description: 'Move one email to Trash, which the reader can restore. With permanent: true and the separately consented email:trash scope, remove it for good. Requires email:write.',
      inputSchema: z.object({
        account_id: mailboxId,
        email_id: emailMessageId,
        permanent: z.boolean().default(false),
      }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(false), destructiveHint: true },
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.emailWrite, async () => {
      if (input.permanent) await requireEmailTrash(ctx, options)
      return deleteMcpEmail(emailToolContext(options), {
        accountId: input.account_id,
        emailId: input.email_id,
        permanent: input.permanent,
      })
    }),
  )

  server.registerTool(
    'email_send',
    {
      title: 'Send email',
      description: 'Send a new message, or one saved draft by id. Requires email:send, confirm: true, and a stable operation_id; the same operation_id with the same arguments answers with the first result instead of sending twice. verified is false when the message was not checked by the assistant.',
      inputSchema: z.object({
        operation_id: operationId,
        account_id: mailboxId,
        confirm: z.boolean().default(false).describe('Must be true; sending is the reader\'s decision, never the model\'s'),
        draft_id: emailMessageId.optional().describe('Send this saved draft; do not also name to, subject, or body'),
        to: z.string().trim().min(3).max(320).optional(),
        subject: emailSubject.optional(),
        body: emailBody.optional(),
      }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(true), openWorldHint: true },
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.emailSend, async () => {
      assertConfirmedSend(input.confirm)
      const result = await runIdempotent({
        db: options.env.DB,
        userId: options.auth.userId,
        operationId: input.operation_id,
        tool: 'email_send',
        request: {
          accountId: input.account_id,
          draftId: input.draft_id ?? null,
          to: input.to ?? null,
          subject: input.subject ?? null,
          body: input.body ?? null,
        },
        execute: () => sendMcpEmail(emailToolContext(options), {
          accountId: input.account_id,
          draftId: input.draft_id,
          to: input.to,
          subject: input.subject,
          body: input.body,
        }, { operationId: input.operation_id }),
      })
      return result
    }),
  )

  server.registerTool(
    'email_send_reply',
    {
      title: 'Send email reply',
      description: 'Send a reply to one email, addressed to its sender and threaded beneath it. Requires email:send, confirm: true, and a stable operation_id; the same operation_id with the same arguments answers with the first result instead of sending twice. verified is false when the message was not checked by the assistant.',
      inputSchema: z.object({
        operation_id: operationId,
        account_id: mailboxId,
        email_id: emailMessageId.describe('The email being replied to'),
        confirm: z.boolean().default(false).describe('Must be true; sending is the reader\'s decision, never the model\'s'),
        subject: emailSubject.optional().describe('Defaults to the original subject with Re:'),
        body: emailBody,
      }),
      outputSchema: generalOutputSchema,
      annotations: { ...writeAnnotations(true), openWorldHint: true },
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.emailSend, async () => {
      assertConfirmedSend(input.confirm)
      const result = await runIdempotent({
        db: options.env.DB,
        userId: options.auth.userId,
        operationId: input.operation_id,
        tool: 'email_send_reply',
        request: {
          accountId: input.account_id,
          emailId: input.email_id,
          subject: input.subject ?? null,
          body: input.body,
        },
        execute: () => sendMcpEmailReply(emailToolContext(options), {
          accountId: input.account_id,
          emailId: input.email_id,
          subject: input.subject,
          body: input.body,
        }, { operationId: input.operation_id }),
      })
      return result
    }),
  )

  server.registerTool(
    'email_mark_read',
    {
      title: 'Mark email read',
      description: 'Mark one email read or unread. Requires email:write.',
      inputSchema: z.object({
        account_id: mailboxId,
        email_id: emailMessageId,
        read: z.boolean().default(true),
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.emailWrite, async () => ({
      status: 'updated',
      ...await markMcpEmailRead(emailToolContext(options), {
        accountId: input.account_id,
        emailId: input.email_id,
        read: input.read,
      }),
    })),
  )

  server.registerTool(
    'email_move',
    {
      title: 'Move email',
      description: 'Move one email into another folder by id or name. Trash is reached through email_delete so it stays reversible. Requires email:write.',
      inputSchema: z.object({
        account_id: mailboxId,
        email_id: emailMessageId,
        folder: emailFolder,
      }),
      outputSchema: generalOutputSchema,
      annotations: writeAnnotations(false),
    },
    async (input, ctx) => writeTool(ctx, options, MCP_SCOPES.emailWrite, async () => ({
      status: 'moved',
      ...await moveMcpEmail(emailToolContext(options), {
        accountId: input.account_id,
        emailId: input.email_id,
        folder: input.folder,
      }),
    })),
  )
}


