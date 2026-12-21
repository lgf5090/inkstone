/** Conversation-level tools: projects, web search, questions and skills. */
import { ASK_QUESTION_TIMEOUT_MS, normalizeAskedQuestions } from '@shared/assistant'
import { ToolError, type ToolDefinition } from './tool-contract'
import { searchMcpNotes } from '../mcp/retrieval'
import { readableNoteIds } from './note-scope'
import { tagSearchFilter } from './note-tools'
import { subscriptionAccess } from './subscription-tools'
import { presentTask } from './task-tools'
import { tool } from './tool-kit'
export const PROJECT_TOOLS: ToolDefinition[] = [
  tool({
    name: 'list_projects',
    permission: 'read',
    maxCallsPerTurn: 2,
    description: 'List the reader\'s projects.',
    fields: {},
    async run(_args, ctx) {
      return {
        projects: (await ctx.store.listProjects()).map((project) => ({
          id: project.id,
          name: project.name,
          description: project.description.slice(0, 200),
        })),
      }
    },
  }),
  tool({
    name: 'create_project',
    permission: 'write',
    maxCallsPerTurn: 2,
    description: 'Create a project that groups tasks.',
    fields: {
      name: { type: 'string', minLength: 1, maxLength: 200 },
      description: { type: 'string', maxLength: 2000, optional: true },
    },
    async run(args, ctx) {
      const name = String(args.name)
      const existing = await ctx.store.findProjectByName(name)
      if (existing) return { existing: { id: existing.id, name: existing.name } }
      const project = await ctx.store.createProject({
        name,
        description: typeof args.description === 'string' ? args.description : '',
      })
      return { created: { id: project.id, name: project.name } }
    },
  }),
]

export const SEARCH_TOOLS: ToolDefinition[] = [
  tool({
    name: 'search',
    permission: 'read',
    maxCallsPerTurn: 2,
    description: 'Search the reader\'s tasks, notes, memories, subscriptions and past conversations at once.',
    fields: { query: { type: 'string', minLength: 1, maxLength: 200 } },
    async run(args, ctx) {
      const query = String(args.query)
      const [tasks, memories, conversations, subscriptions] = await Promise.all([
        ctx.store.listTasks({ query, limit: 5 }),
        // Scoped like every other read of a memory: this tool answers inside a turn, and a turn does not
        // see another project's facts just because it asked a broader question.
        ctx.store.searchMemories(query, 5, 'all', ctx.memoryScope),
        ctx.store.listConversations(query, { limit: 5 }),
        // A subscription is a fact about money and a date, which is exactly what a reader asks the
        // assistant for when they do not want to open the app: "do I still have that gym thing?".
        (async () => {
          const { store, context } = await subscriptionAccess(ctx)
          const folded = query.toLocaleLowerCase()
          return (await store.list(context))
            .filter((item) => `${item.name} ${item.customType} ${item.category} ${item.notes}`.toLocaleLowerCase().includes(folded))
            .slice(0, 5)
            .map((item) => ({
              id: item.id,
              name: item.name,
              amount: item.amount,
              currency: item.currency,
              expiryDate: item.expiryDate.slice(0, 10),
              daysRemaining: item.daysRemaining,
            }))
        })(),
      ])
      const scope = await ctx.noteScope()
      const tagFilter = await tagSearchFilter(ctx.env.DB, ctx.store.userId, scope)
      const notes = await searchMcpNotes(ctx.env, ctx.store.userId, ctx.origin, ctx.ftsEnabled, {
        query,
        limit: 5,
        ...tagFilter,
      })
      const allowed = await readableNoteIds(ctx.env.DB, ctx.store.userId, notes.results.map((hit) => hit.id), scope)
      return {
        tasks: tasks.map(presentTask),
        memories: memories.map((memory) => ({ id: memory.id, content: memory.content, status: memory.status })),
        notes: notes.results.filter((hit) => allowed.has(hit.id))
          .map((hit) => ({ id: hit.id, title: hit.title, excerpt: hit.snippet.slice(0, 200) })),
        conversations: conversations.map((conversation) => ({ id: conversation.id, title: conversation.title })),
        subscriptions,
      }
    },
  }),
  tool({
    name: 'notify_reader',
    permission: 'write',
    maxCallsPerTurn: 1,
    description: 'Post a message to the reader\'s notification centre. Use in scheduled runs to deliver a result.',
    fields: {
      title: { type: 'string', minLength: 1, maxLength: 200 },
      body: { type: 'string', minLength: 1, maxLength: 4000 },
    },
    async run(args, ctx) {
      const notification = await ctx.store.createNotification({
        title: String(args.title),
        body: String(args.body),
      })
      return { notified: notification.id }
    },
  }),
]

export const QUESTION_TOOLS: ToolDefinition[] = [
  tool({
    name: 'ask_user_question',
    permission: 'read',
    maxCallsPerTurn: 1,
    description: 'Pause and ask the reader one to three short questions when their answer is required to continue. The turn resumes with their answers.',
    fields: {
      questions: {
        type: 'array',
        items: 'object',
        maxItems: 3,
        description: 'Each item: { id, title, type: "single" | "multi" | "text", options?: string[2-6], required?: boolean }.',
      },
    },
    async run(args, ctx) {
      const questions = normalizeAskedQuestions(args.questions)
      if (!questions) throw new ToolError('Ask one to three questions, each with a unique id and title; a choice needs two to six options.')
      if (!ctx.conversationId) throw new ToolError('A question can only be asked in a conversation.')
      const question = await ctx.store.createQuestion({
        conversationId: ctx.conversationId,
        callId: ctx.callId ?? '',
        questions,
        expiresAt: Date.now() + ASK_QUESTION_TIMEOUT_MS,
      })
      const settle = async (why: string): Promise<never> => {
        await ctx.store.cancelQuestion(question.id)
        throw new ToolError(why)
      }
      let delay = 1_000
      let waited = 0
      while (waited < ASK_QUESTION_TIMEOUT_MS) {
        if (ctx.signal?.aborted) await settle('The reader stopped this turn before answering.')
        const current = await ctx.store.getQuestion(question.id)
        if (current?.status === 'answered') {
          return { questionId: current.id, answers: current.answers ?? {} }
        }
        if (current?.status === 'cancelled') throw new ToolError('The reader cancelled the question. Ask a different way or continue with what you know.')
        if (current?.status === 'expired') throw new ToolError('The question expired before it was answered. Continue without it, or ask again if it is essential.')
        await new Promise((resolve) => setTimeout(resolve, delay))
        waited += delay
        delay = Math.min(3_000, delay + 500)
        if (ctx.keepAlive && !(await ctx.keepAlive())) await settle('The turn lost its claim while waiting for an answer.')
      }
      await ctx.store.cancelQuestion(question.id)
      throw new ToolError('No answer arrived in ten minutes. Continue without it, or ask again if it is essential.')
    },
  }),
  tool({
    name: 'context_prune_tool_results',
    permission: 'read',
    maxCallsPerTurn: 1,
    description: 'Remove older tool results from what the model is shown on later turns, keeping the answers themselves. Use when old tool output is crowding the conversation.',
    fields: {
      keep_recent: {
        type: 'integer',
        optional: true,
        description: 'How many of the newest answers keep their tool payloads. Defaults to 6.',
      },
    },
    async run(args, ctx) {
      if (!ctx.conversationId) throw new ToolError('Tool results can only be pruned inside a conversation.')
      const requested = typeof args.keep_recent === 'number' ? Math.trunc(args.keep_recent) : 6
      const keep = Math.min(50, Math.max(1, requested))
      const pruned = await ctx.store.pruneToolResults(ctx.conversationId, keep)
      return { pruned, kept: keep }
    },
  }),
]

export const SKILL_TOOLS: ToolDefinition[] = [
  tool({
    name: 'read_skill',
    permission: 'read',
    maxCallsPerTurn: 10,
    description: 'Read the full instructions of one of the reader\'s saved Skills by id. Use when the turn was given only its name and description.',
    fields: { id: { type: 'string', minLength: 1, maxLength: 64 } },
    async run(args, ctx) {
      const skill = await ctx.store.getSkill(String(args.id))
      // A Skill from another account is simply not this reader's, and the model is told the same thing a
      // missing id says; distinguishing the two would confirm an id the caller never had.
      if (!skill || skill.enabled === false) throw new ToolError('That skill is not available.')
      return { id: skill.id, title: skill.title, description: skill.description, content: skill.content }
    },
  }),
  tool({
    name: 'delegate_subagent',
    permission: 'read',
    maxCallsPerTurn: 2,
    description: 'Give one self-contained subtask to a child agent with its own context. The child cannot ask the reader anything or delegate further; it returns its result and a count of the tools it used.',
    fields: {
      description: { type: 'string', minLength: 1, maxLength: 200 },
      prompt: { type: 'string', minLength: 1, maxLength: 8_000 },
      modelId: { type: 'string', optional: true, maxLength: 64 },
      mode: { type: 'string', enum: ['sync', 'async'], optional: true },
    },
    requires: (_env, settings, ctx) => settings.subagentEnabled && Boolean(ctx.runSubagent),
    async run(args, ctx) {
      if (!ctx.runSubagent) throw new ToolError('Sub-agents are not available in this turn.')
      const input = {
        description: String(args.description),
        prompt: String(args.prompt),
        modelId: typeof args.modelId === 'string' ? args.modelId : null,
      }
      if (args.mode === 'async') {
        if (!ctx.runSubagentAsync) throw new ToolError('Background sub-agents are switched off.')
        return await ctx.runSubagentAsync(input)
      }
      return await ctx.runSubagent(input)
    },
  }),
]
