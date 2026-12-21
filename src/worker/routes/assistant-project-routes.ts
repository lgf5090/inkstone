/** Assistant project and knowledge-base routes. */
import { Hono } from 'hono'
import { ASSISTANT_TOOL_BY_NAME, ASSISTANT_TOOL_MODES, parseCustomParams, MAX_CUSTOM_PARAMS, PROJECT_MCP_MODES, type Project, type ProjectMcpMode, MAX_PROJECT_NOTES, MAX_MESSAGE_CHARS, type AssistantToolMode } from '@shared/assistant'
import { parseAssistantIcon } from '@shared/assistant-icons'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { isValidId } from '../lib/id'
import { AssistantStore } from '../assistant/store'
import { optionalText, optionalTextAllowEmpty, requiredId, store, text } from './assistant-route-support'
export const projectRoutes = new Hono<AppBindings>()
// ------------------------------------------------------------------ projects

projectRoutes.get('/projects', async (c) => c.json({ projects: await store(c).listProjects() }))

/** Each project with how many conversations answer under it, plus the ones under none. */
projectRoutes.get('/projects/summary', async (c) => c.json(await store(c).conversationProjectSummary()))

/**
 * The pages a project names as its knowledge base, checked against this account.
 *
 * Refused rather than filtered, which is what `noteScope` does to a folder id: a project that silently
 * kept three of the ten pages picked would answer as if it had the other seven, and the reader has no way
 * to see the difference. An id that is not this account's live note is the same fact twice over — either
 * a stranger's row, which must never be filed here, or a page already deleted, which the reader should be
 * told about rather than have tidied away.
 */
export async function projectNoteIds(s: AssistantStore, value: unknown): Promise<string[]> {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  for (const entry of value) {
    if (ids.length >= MAX_PROJECT_NOTES) throw ApiError.badRequest(`A project can name at most ${MAX_PROJECT_NOTES} notes.`)
    if (!isValidId(entry)) throw ApiError.badRequest('A project names its notes by note id.')
    if (!(await s.knownNote(entry))) throw ApiError.badRequest('That project names a note you do not have.')
    if (!ids.includes(entry)) ids.push(entry)
  }
  return ids
}

/** Folder ids an Agent may read or exclude. Shape only; the scope resolver owns ownership. */
export function projectFolderIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((id): id is string => typeof id === 'string' && isValidId(id)).slice(0, 12)
}

/**
 * The built-in tools an Agent may use.
 *
 * Unknown names are refused rather than dropped: a name that is not in this build's catalog is either a
 * typo or a tool that was removed, and either way a silently shortened list would read as an Agent that
 * can do less than its editor shows.
 */
export function projectTools(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const names: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || !ASSISTANT_TOOL_BY_NAME.has(entry)) {
      throw ApiError.badRequest('An Agent can only name built-in tools this build knows.')
    }
    if (!names.includes(entry)) names.push(entry)
  }
  return names
}

export function projectToolOverrides(value: unknown): Record<string, AssistantToolMode> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, AssistantToolMode> = {}
  for (const [name, mode] of Object.entries(value as Record<string, unknown>)) {
    if (!ASSISTANT_TOOL_BY_NAME.has(name)) throw ApiError.badRequest(`Unknown tool override: ${name}`)
    if (typeof mode !== 'string' || !ASSISTANT_TOOL_MODES.includes(mode as AssistantToolMode)) {
      throw ApiError.badRequest(`Unknown approval mode for ${name}.`)
    }
    out[name] = mode as AssistantToolMode
  }
  return out
}

export async function projectSkillIds(s: AssistantStore, value: unknown): Promise<string[]> {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  for (const entry of value) {
    if (!isValidId(entry) || !(await s.getSkill(entry))) {
      throw ApiError.badRequest('That Agent names a skill you do not have.')
    }
    if (!ids.includes(entry)) ids.push(entry)
  }
  return ids
}

export function projectIcon(value: unknown): string {
  const text = optionalText(value, 4096)
  if (!text) return ''
  return parseAssistantIcon(text) ?? ''
}

export function projectGroup(value: unknown): string {
  return optionalText(value, 60) ?? ''
}

/** The base ids an Agent answers from. Refused rather than dropped when one is not this account's. */
export async function projectKnowledgeBaseIds(s: AssistantStore, value: unknown): Promise<string[]> {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  for (const entry of value) {
    if (ids.length >= 12) throw ApiError.badRequest('An Agent can link at most 12 knowledge bases.')
    if (!isValidId(entry) || !(await s.getKnowledgeBase(entry))) {
      throw ApiError.badRequest('That Agent links a knowledge base you do not have.')
    }
    if (!ids.includes(entry)) ids.push(entry)
  }
  return ids
}

export function boundedProjectNumber(value: unknown, min: number, max: number): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) throw ApiError.badRequest('That setting must be a number.')
  return Math.min(max, Math.max(min, value))
}

/**
 * The assistant's own knobs, validated as one object.
 *
 * Every field is optional in the request so the model/settings panels can save only what they own; the
 * store merges the named ones over the row's current document.
 */
export function projectAssistantSettings(body: Record<string, unknown>): Partial<Project> {
  const out: Partial<Project> = {}
  if (body.temperature !== undefined) out.temperature = boundedProjectNumber(body.temperature, 0, 1.5)
  if (body.topP !== undefined) out.topP = boundedProjectNumber(body.topP, 0, 1)
  if (body.maxOutputTokens !== undefined) out.maxOutputTokens = boundedProjectNumber(body.maxOutputTokens, 64, 200_000)
  if (body.stream !== undefined) out.stream = body.stream !== false
  if (body.maxToolRounds !== undefined) out.maxToolRounds = boundedProjectNumber(body.maxToolRounds, 1, 50)
  if (body.keepRecentMessages !== undefined) out.keepRecentMessages = boundedProjectNumber(body.keepRecentMessages, 1, 200)
  if (body.contextCustom !== undefined) out.contextCustom = body.contextCustom === true
  if (body.autoCompactMode !== undefined) {
    if (!['off', 'absolute', 'ratio'].includes(String(body.autoCompactMode))) throw ApiError.badRequest('Unknown compaction mode.')
    out.autoCompactMode = body.autoCompactMode as Project['autoCompactMode']
  }
  if (body.autoCompactTokens !== undefined) out.autoCompactTokens = boundedProjectNumber(body.autoCompactTokens, 10_000, 2_000_000) ?? 100_000
  if (body.autoCompactRatio !== undefined) out.autoCompactRatio = boundedProjectNumber(body.autoCompactRatio, 0.3, 0.95) ?? 0.8
  if (body.customParams !== undefined) out.customParams = parseCustomParams(body.customParams).slice(0, MAX_CUSTOM_PARAMS)
  if (body.mcpMode !== undefined) {
    if (!PROJECT_MCP_MODES.includes(body.mcpMode as ProjectMcpMode)) throw ApiError.badRequest('Unknown MCP mode.')
    out.mcpMode = body.mcpMode as ProjectMcpMode
  }
  if (body.mcpServerIds !== undefined) {
    if (!Array.isArray(body.mcpServerIds)) throw ApiError.badRequest('MCP servers are named by id.')
    out.mcpServerIds = body.mcpServerIds
      .filter((id): id is string => typeof id === 'string' && isValidId(id))
      .slice(0, 40)
  }
  return out
}

projectRoutes.post('/projects', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const name = text(body.name, 200)
  const noteIds = await projectNoteIds(s, body.noteIds)
  const skillIds = await projectSkillIds(s, body.skillIds)
  const knowledgeBaseIds = await projectKnowledgeBaseIds(s, body.knowledgeBaseIds)
  const existing = await s.findProjectByName(name)
  if (existing) return c.json({ project: existing })
  const project = await s.createProject({
    name,
    description: optionalText(body.description, 2000) ?? '',
    icon: projectIcon(body.icon),
    // A standing brief is read every turn in the project, so it gets the same ceiling as a message.
    instructions: optionalText(body.instructions, MAX_MESSAGE_CHARS) ?? '',
    noteScope: projectFolderIds(body.noteScope),
    excludeScope: projectFolderIds(body.excludeScope),
    noteIds,
    modelId: body.modelId === null
      ? null
      : typeof body.modelId === 'string' && isValidId(body.modelId)
        ? body.modelId
        : null,
    tools: projectTools(body.tools),
    toolsLimited: body.toolsLimited === true,
    toolOverrides: projectToolOverrides(body.toolOverrides),
    skillIds,
    group: projectGroup(body.group),
    ...projectAssistantSettings(body),
    knowledgeBaseIds,
    focusSync: body.focusSync !== false,
    timeAware: body.timeAware !== false,
    readProjectInstructions: body.readProjectInstructions === true,
    position: typeof body.position === 'number' && Number.isFinite(body.position) ? body.position : 0,
  })
  return c.json({ project }, 201)
})

projectRoutes.patch('/projects/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  // Checked before anything is written, so a list naming one page the account does not have leaves the row
  // exactly as it was rather than half-saved.
  const noteIds = body.noteIds !== undefined ? await projectNoteIds(s, body.noteIds) : undefined
  const skillIds = body.skillIds !== undefined ? await projectSkillIds(s, body.skillIds) : undefined
  const knowledgeBaseIds = body.knowledgeBaseIds !== undefined ? await projectKnowledgeBaseIds(s, body.knowledgeBaseIds) : undefined
  const project = await s.updateProject(id, {
    ...(body.name !== undefined ? { name: text(body.name, 200) } : {}),
    ...(body.description !== undefined ? { description: optionalText(body.description, 2000) ?? '' } : {}),
    ...(body.icon !== undefined ? { icon: projectIcon(body.icon) } : {}),
    // A standing brief is read every turn in the project, so it gets the same ceiling as a message.
    ...(body.instructions !== undefined ? { instructions: optionalTextAllowEmpty(body.instructions, MAX_MESSAGE_CHARS) } : {}),
    ...(body.noteScope !== undefined ? { noteScope: projectFolderIds(body.noteScope) } : {}),
    ...(body.excludeScope !== undefined ? { excludeScope: projectFolderIds(body.excludeScope) } : {}),
    ...(noteIds !== undefined ? { noteIds } : {}),
    ...(body.modelId !== undefined
      ? { modelId: body.modelId === null ? null : isValidId(body.modelId) ? body.modelId : undefined }
      : {}),
    ...(body.tools !== undefined ? { tools: projectTools(body.tools) } : {}),
    ...(body.toolsLimited !== undefined ? { toolsLimited: body.toolsLimited === true } : {}),
    ...(body.toolOverrides !== undefined ? { toolOverrides: projectToolOverrides(body.toolOverrides) } : {}),
    ...(skillIds !== undefined ? { skillIds } : {}),
    ...(body.group !== undefined ? { group: projectGroup(body.group) } : {}),
    ...projectAssistantSettings(body),
    ...(knowledgeBaseIds !== undefined ? { knowledgeBaseIds } : {}),
    ...(body.focusSync !== undefined ? { focusSync: body.focusSync !== false } : {}),
    ...(body.timeAware !== undefined ? { timeAware: body.timeAware !== false } : {}),
    ...(body.readProjectInstructions !== undefined ? { readProjectInstructions: body.readProjectInstructions === true } : {}),
    ...(body.position !== undefined && typeof body.position === 'number' && Number.isFinite(body.position)
      ? { position: body.position }
      : {}),
  })
  if (!project) throw ApiError.notFound('Project not found')
  return c.json({ project })
})

projectRoutes.delete('/projects/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getProject(id))) throw ApiError.notFound('Project not found')
  await s.deleteProject(id)
  return c.json({ deleted: true })
})

// ----------------------------------------------------------- knowledge bases

export const MAX_KNOWLEDGE_BASES = 40

export const MAX_KNOWLEDGE_NAME_CHARS = 120

export const MAX_KNOWLEDGE_DESCRIPTION_CHARS = 2_000

/**
 * One page of a reader-owned PDF, indexed for the knowledge base.
 *
 * The worker cannot read a PDF, so the browser extracts the page and sends its words. Ownership is the
 * reader's own `reader_books` row; deleting the book deletes these chunks with it. Four chunks at most,
 * so a dense page does not turn into an unbounded number of embedding calls.
 */
projectRoutes.get('/knowledge-bases', async (c) => c.json({ knowledgeBases: await store(c).listKnowledgeBases() }))

projectRoutes.post('/knowledge-bases', async (c) => {
  const s = store(c)
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const name = text(body.name, MAX_KNOWLEDGE_NAME_CHARS)
  const existing = await s.findKnowledgeBaseByName(name)
  if (existing) return c.json({ knowledgeBase: existing })
  if ((await s.listKnowledgeBases()).length >= MAX_KNOWLEDGE_BASES) {
    throw ApiError.badRequest(`An account can keep at most ${MAX_KNOWLEDGE_BASES} knowledge bases.`)
  }
  const knowledgeBase = await s.createKnowledgeBase({
    name,
    description: optionalText(body.description, MAX_KNOWLEDGE_DESCRIPTION_CHARS) ?? '',
    includeScope: projectFolderIds(body.includeScope),
    excludeScope: projectFolderIds(body.excludeScope),
  })
  return c.json({ knowledgeBase }, 201)
})

projectRoutes.patch('/knowledge-bases/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  const knowledgeBase = await s.updateKnowledgeBase(id, {
    ...(body.name !== undefined ? { name: text(body.name, MAX_KNOWLEDGE_NAME_CHARS) } : {}),
    ...(body.description !== undefined ? { description: optionalTextAllowEmpty(body.description, MAX_KNOWLEDGE_DESCRIPTION_CHARS) } : {}),
    ...(body.includeScope !== undefined ? { includeScope: projectFolderIds(body.includeScope) } : {}),
    ...(body.excludeScope !== undefined ? { excludeScope: projectFolderIds(body.excludeScope) } : {}),
  })
  if (!knowledgeBase) throw ApiError.notFound('Knowledge base not found')
  return c.json({ knowledgeBase })
})

projectRoutes.delete('/knowledge-bases/:id', async (c) => {
  const s = store(c)
  const id = requiredId(c.req.param('id'))
  if (!(await s.getKnowledgeBase(id))) throw ApiError.notFound('Knowledge base not found')
  await s.deleteKnowledgeBase(id)
  return c.json({ deleted: true })
})
