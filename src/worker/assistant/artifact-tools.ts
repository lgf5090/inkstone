/** Artifact tool definitions for the assistant. */
import type { AssistantArtifact } from '@shared/assistant'
import { MAX_ARTIFACT_CONTENT_CHARS, MAX_ARTIFACT_TITLE_CHARS, MAX_ARTIFACTS_PER_CONVERSATION } from '@shared/assistant'
import { ToolError, type ToolContext, type ToolDefinition } from './tool-contract'
import { ArtifactVersionConflictError } from './store'
import { tool } from './tool-kit'
/** How much of a draft one read returns by default, and the most it will return at once. */
export const READ_ARTIFACT_DEFAULT_CHARS = 12_000

export const READ_ARTIFACT_MAX_CHARS = 20_000

export function requireConversation(ctx: ToolContext): string {
  if (!ctx.conversationId) throw new ToolError('Drafts belong to a conversation, and this run has none.')
  return ctx.conversationId
}

/**
 * The draft a tool means: the one named, or the one the reader has open.
 *
 * The row is read fresh every time rather than taken from the turn context, because the reader may
 * have typed into it between two tool calls — and the version check on the write is what turns that
 * into a refusal instead of an overwrite.
 */
export async function resolveArtifact(ref: unknown, ctx: ToolContext): Promise<AssistantArtifact> {
  const conversationId = requireConversation(ctx)
  const id = typeof ref === 'string' && ref.trim() ? ref.trim() : ctx.artifactContext?.id
  if (!id) throw new ToolError('No draft is open. Call list_artifacts to see the drafts in this conversation, then pass its id.')
  const artifact = await ctx.store.getArtifact(id)
  if (!artifact || artifact.conversationId !== conversationId) throw new ToolError('No such draft in this conversation.')
  return artifact
}

/** The metadata a write returns: enough for the model and the panel, never the whole document. */
export function artifactReceipt(artifact: AssistantArtifact, created: boolean): Record<string, unknown> {
  return {
    artifact: {
      id: artifact.id,
      title: artifact.title,
      version: artifact.version,
      chars: artifact.content.length,
      created,
    },
  }
}

export const ARTIFACT_TOOLS: ToolDefinition[] = [
  tool({
    name: 'list_artifacts',
    permission: 'read',
    maxCallsPerTurn: 2,
    description: 'List the drafts this conversation keeps in the canvas, with their ids, titles and versions.',
    fields: {},
    async run(_args, ctx) {
      const conversationId = requireConversation(ctx)
      const artifacts = await ctx.store.listArtifacts(conversationId)
      return {
        artifacts: artifacts.map((artifact) => ({
          id: artifact.id,
          title: artifact.title,
          version: artifact.version,
          chars: artifact.content.length,
          updated_at: artifact.updatedAt,
        })),
      }
    },
  }),
  tool({
    name: 'read_artifact',
    permission: 'read',
    maxCallsPerTurn: 3,
    description: 'Read a draft\'s text. Omit id to read the draft the reader has open. Long drafts can be read in slices with offset and limit.',
    fields: {
      id: { type: 'string', minLength: 1, maxLength: 26, optional: true, description: 'The draft id; defaults to the open draft.' },
      offset: { type: 'integer', minimum: 0, optional: true },
      limit: { type: 'integer', minimum: 1, maximum: READ_ARTIFACT_MAX_CHARS, optional: true },
    },
    async run(args, ctx) {
      const artifact = await resolveArtifact(args.id, ctx)
      const offset = typeof args.offset === 'number' ? Math.max(0, Math.trunc(args.offset)) : 0
      const limit = typeof args.limit === 'number'
        ? Math.min(READ_ARTIFACT_MAX_CHARS, Math.max(1, Math.trunc(args.limit)))
        : READ_ARTIFACT_DEFAULT_CHARS
      const content = artifact.content.slice(offset, offset + limit)
      return {
        artifact: {
          id: artifact.id,
          title: artifact.title,
          version: artifact.version,
          chars: artifact.content.length,
          offset,
          content,
          truncated: offset + content.length < artifact.content.length,
        },
      }
    },
  }),
  tool({
    name: 'create_artifact',
    permission: 'write',
    maxCallsPerTurn: 2,
    description: 'Create a new draft in the canvas and show it to the reader. Use this for a document, plan, spec or long piece they will keep working on, not for a short answer.',
    fields: {
      title: { type: 'string', maxLength: MAX_ARTIFACT_TITLE_CHARS, optional: true },
      content: { type: 'string', maxLength: MAX_ARTIFACT_CONTENT_CHARS },
    },
    async run(args, ctx) {
      const conversationId = requireConversation(ctx)
      if (await ctx.store.countArtifacts(conversationId) >= MAX_ARTIFACTS_PER_CONVERSATION) {
        throw new ToolError(`This conversation already holds ${MAX_ARTIFACTS_PER_CONVERSATION} drafts. Edit one instead of making another.`)
      }
      const title = typeof args.title === 'string' ? args.title.slice(0, MAX_ARTIFACT_TITLE_CHARS) : ''
      const content = String(args.content).slice(0, MAX_ARTIFACT_CONTENT_CHARS)
      const artifact = await ctx.store.createArtifact({
        conversationId,
        title,
        content,
        source: 'assistant',
      })
      await ctx.store.recordActivity('artifact.created', title || 'Untitled draft')
      return artifactReceipt(artifact, true)
    },
  }),
  tool({
    name: 'update_artifact',
    permission: 'write',
    maxCallsPerTurn: 4,
    description: 'Rewrite a draft. Omit id for the open draft. Read it first. Use content to replace the whole body, append to add at the end, or find and replace to change one exact passage.',
    fields: {
      id: { type: 'string', minLength: 1, maxLength: 26, optional: true, description: 'The draft id; defaults to the open draft.' },
      title: { type: 'string', maxLength: MAX_ARTIFACT_TITLE_CHARS, optional: true },
      content: { type: 'string', maxLength: MAX_ARTIFACT_CONTENT_CHARS, optional: true },
      append: { type: 'string', maxLength: 20_000, optional: true },
      find: { type: 'string', maxLength: 8_000, optional: true, description: 'Exact text to replace; must occur once.' },
      replace: { type: 'string', maxLength: 20_000, optional: true, description: 'The text that takes the place of find.' },
    },
    async run(args, ctx) {
      const artifact = await resolveArtifact(args.id, ctx)
      const hasContent = typeof args.content === 'string'
      const hasAppend = typeof args.append === 'string'
      const hasFind = typeof args.find === 'string'
      const hasReplace = typeof args.replace === 'string'
      if (hasFind !== hasReplace) throw new ToolError('find and replace have to be given together.')
      if ([hasContent, hasAppend, hasFind].filter(Boolean).length > 1) {
        throw new ToolError('Choose one: content, append, or find + replace.')
      }
      if (!hasContent && !hasAppend && !hasFind && typeof args.title !== 'string') {
        throw new ToolError('Name content, append, find + replace, or a new title.')
      }
      let next = artifact.content
      if (hasContent) {
        next = String(args.content)
      } else if (hasAppend) {
        const separator = next && !next.endsWith('\n') ? '\n' : ''
        next = `${next}${separator}${String(args.append)}`
      } else if (hasFind) {
        const find = String(args.find)
        if (!find) throw new ToolError('find cannot be empty.')
        const at = next.indexOf(find)
        if (at < 0) throw new ToolError('The text to replace was not found. Read the draft and use an exact excerpt.')
        if (next.indexOf(find, at + find.length) >= 0) {
          throw new ToolError('That text occurs more than once. Use a longer excerpt that appears only once.')
        }
        next = `${next.slice(0, at)}${String(args.replace)}${next.slice(at + find.length)}`
      }
      const title = typeof args.title === 'string' ? args.title.slice(0, MAX_ARTIFACT_TITLE_CHARS) : artifact.title
      const unchanged = next === artifact.content && title === artifact.title
      if (unchanged) return { ...artifactReceipt(artifact, false), changed: false }
      let updated: AssistantArtifact | null
      try {
        updated = await ctx.store.updateArtifact(
          artifact.id,
          { content: next, title },
          { source: 'assistant', baseVersion: artifact.version },
        )
      } catch (error) {
        if (error instanceof ArtifactVersionConflictError) {
          throw new ToolError('The draft changed while you were writing. Read it again, then make the change against the new version.')
        }
        throw error
      }
      if (!updated) throw new ToolError('The draft disappeared before it could be written.')
      await ctx.store.recordActivity('artifact.updated', updated.title || 'Untitled draft')
      return { ...artifactReceipt(updated, false), changed: true }
    },
  }),
]
