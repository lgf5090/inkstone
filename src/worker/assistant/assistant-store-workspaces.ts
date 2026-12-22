import { toKnowledgeBase } from './assistant-store-task-rows'

import type { AssistantCustomParam, ProjectMcpMode, AssistantToolMode, Automation, AutomationKind, AutomationRun, AutomationStatus, KnowledgeBase, Project } from '@shared/assistant'

import { type ScheduleSpec } from '@shared/assistant-schedule'
import { chunkMarks, idChunks } from '../db/writes'
import { newId } from '../lib/id'
import { toAutomation, toRun } from './assistant-store-automation-rows'

import { projectAssistantSettings, toProject } from './assistant-store-task-rows'
import type { AutomationRow, RunRow } from './assistant-store-automation-rows'

import type { KnowledgeBaseRow, ProjectAssistantSettings, ProjectRow } from './assistant-store-task-rows'

import { AssistantStoreNotifications } from './assistant-store-notifications'

export abstract class AssistantStoreWorkspaces extends AssistantStoreNotifications {
async listProjects(): Promise<Project[]> {
    const list = await this.rows<ProjectRow>(
      `SELECT * FROM chat_projects WHERE user_id = ?1 ORDER BY position ASC, name COLLATE NOCASE`,
      this.userId,
    )
    return list.map(toProject)
  }

async getProject(id: string): Promise<Project | null> {
    const r = await this.one<ProjectRow>(`SELECT * FROM chat_projects WHERE user_id = ?1 AND id = ?2`, this.userId, id)
    return r ? toProject(r) : null
  }

async findProjectByName(name: string): Promise<Project | null> {
    const r = await this.one<ProjectRow>(
      `SELECT * FROM chat_projects WHERE user_id = ?1 AND lower(name) = lower(?2) LIMIT 1`,
      this.userId, name.trim(),
    )
    return r ? toProject(r) : null
  }

async createProject(input: {
    name: string
    description?: string
    icon?: string
    instructions?: string
    noteScope?: string[]
    excludeScope?: string[]
    noteIds?: string[]
    modelId?: string | null
    tools?: string[]
    toolsLimited?: boolean
    toolOverrides?: Record<string, AssistantToolMode>
    skillIds?: string[]
    group?: string
    temperature?: number | null
    topP?: number | null
    maxOutputTokens?: number | null
    stream?: boolean
    maxToolRounds?: number | null
    keepRecentMessages?: number | null
    contextCustom?: boolean
    autoCompactMode?: Project['autoCompactMode']
    autoCompactTokens?: number
    autoCompactRatio?: number
    customParams?: AssistantCustomParam[]
    mcpMode?: ProjectMcpMode
    mcpServerIds?: string[]
    knowledgeBaseIds?: string[]
    focusSync?: boolean
    timeAware?: boolean
    readProjectInstructions?: boolean
    position?: number
  }): Promise<Project> {
    const id = newId()
    const at = Date.now()
    const name = input.name.trim()
    const description = input.description ?? ''
    const icon = input.icon ?? ''
    const instructions = input.instructions ?? ''
    const noteScope = input.noteScope ?? []
    const excludeScope = input.excludeScope ?? []
    const noteIds = input.noteIds ?? []
    const modelId = input.modelId ?? null
    const tools = input.tools ?? []
    const toolsLimited = input.toolsLimited === true
    const toolOverrides = input.toolOverrides ?? {}
    const skillIds = input.skillIds ?? []
    const group = input.group ?? ''
    const settings: ProjectAssistantSettings = {
      temperature: input.temperature ?? null,
      topP: input.topP ?? null,
      maxOutputTokens: input.maxOutputTokens ?? null,
      stream: input.stream !== false,
      maxToolRounds: input.maxToolRounds ?? null,
      keepRecentMessages: input.keepRecentMessages ?? null,
      contextCustom: input.contextCustom === true,
      autoCompactMode: input.autoCompactMode ?? 'off',
      autoCompactTokens: input.autoCompactTokens ?? 100_000,
      autoCompactRatio: input.autoCompactRatio ?? 0.8,
      customParams: input.customParams ?? [],
      mcpMode: input.mcpMode ?? 'auto',
      mcpServerIds: input.mcpServerIds ?? [],
    }
    const knowledgeBaseIds = input.knowledgeBaseIds ?? []
    const focusSync = input.focusSync !== false
    const timeAware = input.timeAware !== false
    const readProjectInstructions = input.readProjectInstructions === true
    const position = input.position ?? 0
    await this.write(
      `INSERT INTO chat_projects
         (id, user_id, name, description, icon, instructions, note_scope, exclude_scope, note_ids, model_id,
          tools, tools_limited, tool_overrides, skill_ids, group_name, settings_json, knowledge_base_ids,
          focus_sync, time_aware, read_project_instructions, position, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)`,
      id, name, description, icon, instructions, JSON.stringify(noteScope), JSON.stringify(excludeScope),
      JSON.stringify(noteIds), modelId, JSON.stringify(tools), toolsLimited ? 1 : 0, JSON.stringify(toolOverrides),
      JSON.stringify(skillIds), group, JSON.stringify(settings), JSON.stringify(knowledgeBaseIds),
      focusSync ? 1 : 0, timeAware ? 1 : 0, readProjectInstructions ? 1 : 0,
      position, at, at,
    )
    return {
      id, name, description, icon, instructions, noteScope, excludeScope, noteIds, modelId,
      tools, toolsLimited, toolOverrides, skillIds, group, ...settings, knowledgeBaseIds,
      focusSync, timeAware, readProjectInstructions,
      position, createdAt: at, updatedAt: at,
    }
  }

async updateProject(id: string, patch: {
    name?: string
    description?: string
    icon?: string
    instructions?: string
    noteScope?: string[]
    excludeScope?: string[]
    noteIds?: string[]
    modelId?: string | null
    tools?: string[]
    toolsLimited?: boolean
    toolOverrides?: Record<string, AssistantToolMode>
    skillIds?: string[]
    group?: string
    temperature?: number | null
    topP?: number | null
    maxOutputTokens?: number | null
    stream?: boolean
    maxToolRounds?: number | null
    keepRecentMessages?: number | null
    contextCustom?: boolean
    autoCompactMode?: Project['autoCompactMode']
    autoCompactTokens?: number
    autoCompactRatio?: number
    customParams?: AssistantCustomParam[]
    mcpMode?: ProjectMcpMode
    mcpServerIds?: string[]
    knowledgeBaseIds?: string[]
    focusSync?: boolean
    timeAware?: boolean
    readProjectInstructions?: boolean
    position?: number
  }): Promise<Project | null> {
    const fields: (readonly [string, unknown])[] = []
    const set = (column: string, value: unknown): void => { fields.push([column, value]) }
    // Only the fields the patch names: a project's instructions saved from one panel must not stamp the
    // model or the note scope another panel wrote in between. `modelId: null` is a value — the project
    // stops filing its facts anywhere.
    if (patch.name !== undefined) set('name', patch.name.trim())
    if (patch.description !== undefined) set('description', patch.description)
    if (patch.icon !== undefined) set('icon', patch.icon)
    if (patch.instructions !== undefined) set('instructions', patch.instructions)
    if (patch.noteScope !== undefined) set('note_scope', JSON.stringify(patch.noteScope))
    if (patch.excludeScope !== undefined) set('exclude_scope', JSON.stringify(patch.excludeScope))
    if (patch.noteIds !== undefined) set('note_ids', JSON.stringify(patch.noteIds))
    if (patch.modelId !== undefined) set('model_id', patch.modelId)
    if (patch.tools !== undefined) set('tools', JSON.stringify(patch.tools))
    if (patch.toolsLimited !== undefined) set('tools_limited', patch.toolsLimited ? 1 : 0)
    if (patch.toolOverrides !== undefined) set('tool_overrides', JSON.stringify(patch.toolOverrides))
    if (patch.skillIds !== undefined) set('skill_ids', JSON.stringify(patch.skillIds))
    if (patch.group !== undefined) set('group_name', patch.group)
    // The assistant's own knobs are one stored document. A patch that names one of them reads the row and
    // writes the merged document, because a partial write here would silently reset every other knob.
    const touchesSettings = patch.temperature !== undefined || patch.topP !== undefined || patch.maxOutputTokens !== undefined
      || patch.stream !== undefined || patch.maxToolRounds !== undefined || patch.keepRecentMessages !== undefined
      || patch.contextCustom !== undefined || patch.autoCompactMode !== undefined || patch.autoCompactTokens !== undefined
      || patch.autoCompactRatio !== undefined || patch.customParams !== undefined || patch.mcpMode !== undefined
      || patch.mcpServerIds !== undefined
    if (touchesSettings) {
      const current = await this.getProject(id)
      if (!current) return null
      const merged = projectAssistantSettings({
        ...projectAssistantSettings(current),
        ...(patch.temperature !== undefined ? { temperature: patch.temperature } : {}),
        ...(patch.topP !== undefined ? { topP: patch.topP } : {}),
        ...(patch.maxOutputTokens !== undefined ? { maxOutputTokens: patch.maxOutputTokens } : {}),
        ...(patch.stream !== undefined ? { stream: patch.stream } : {}),
        ...(patch.maxToolRounds !== undefined ? { maxToolRounds: patch.maxToolRounds } : {}),
        ...(patch.keepRecentMessages !== undefined ? { keepRecentMessages: patch.keepRecentMessages } : {}),
        ...(patch.contextCustom !== undefined ? { contextCustom: patch.contextCustom } : {}),
        ...(patch.autoCompactMode !== undefined ? { autoCompactMode: patch.autoCompactMode } : {}),
        ...(patch.autoCompactTokens !== undefined ? { autoCompactTokens: patch.autoCompactTokens } : {}),
        ...(patch.autoCompactRatio !== undefined ? { autoCompactRatio: patch.autoCompactRatio } : {}),
        ...(patch.customParams !== undefined ? { customParams: patch.customParams } : {}),
        ...(patch.mcpMode !== undefined ? { mcpMode: patch.mcpMode } : {}),
        ...(patch.mcpServerIds !== undefined ? { mcpServerIds: patch.mcpServerIds } : {}),
      })
      set('settings_json', JSON.stringify(merged))
    }
    if (patch.knowledgeBaseIds !== undefined) set('knowledge_base_ids', JSON.stringify(patch.knowledgeBaseIds))
    if (patch.focusSync !== undefined) set('focus_sync', patch.focusSync ? 1 : 0)
    if (patch.timeAware !== undefined) set('time_aware', patch.timeAware ? 1 : 0)
    if (patch.readProjectInstructions !== undefined) set('read_project_instructions', patch.readProjectInstructions ? 1 : 0)
    if (patch.position !== undefined) set('position', patch.position)
    set('updated_at', Date.now())
    const changes = await this.partialUpdate('chat_projects', id, fields)
    return changes ? await this.getProject(id) : null
  }

async deleteProject(id: string): Promise<void> {
    // The project's facts go with it. Neither alternative is acceptable: keeping them would either
    // resurrect them as the account's own — one client's facts surfacing in every other conversation —
    // or strand them under a project that no longer exists, listed on the memory page and unreachable by
    // any turn. A conversation is a record and stays; a fact about a context that is gone does not.
    const filed = await this.rows<{ id: string, content: string }>(
      `SELECT id, content FROM chat_memories WHERE user_id = ?1 AND project_id = ?2`, this.userId, id,
    )
    if (filed.length) {
      // The vectors go with the facts: `memoryEmbeddingCount` is a plain count of rows, so a vector whose
      // memory is gone would keep inflating the number on the settings card while no turn could recall it.
      // The review rows are not cleaned here — `listReviews` already drops the ones whose memory is
      // missing, so a delete would be a second copy of that rule. A project with a hundred facts or
      // more deletes in chunks, for the same bound-parameter reason the listings do.
      for (const chunk of idChunks(filed.map((memory) => memory.id))) {
        await this.write(`DELETE FROM chat_memory_embeddings WHERE user_id = ?1 AND memory_id IN (${chunkMarks(chunk)})`, ...chunk)
      }
    }
    await this.write(`DELETE FROM chat_memories WHERE user_id = ?1 AND project_id = ?2`, id)
    // The activity feed quoted each fact when it was learned; the fact is gone, so the quote goes too —
    // the same promise `deleteMemory` keeps, for the same reason.
    for (const memory of filed) await this.deleteActivityQuoting('memory.created', memory.content)
    await this.write(`UPDATE todos_tasks SET project_id = NULL, rev = rev + 1 WHERE user_id = ?1 AND project_id = ?2`, id)
    await this.write(`DELETE FROM chat_projects WHERE user_id = ?1 AND id = ?2`, id)
  }

async resolveProject(ref: string): Promise<Project | null> {
    return (await this.getProject(ref)) ?? (await this.findProjectByName(ref))
  }

async listKnowledgeBases(): Promise<KnowledgeBase[]> {
    const list = await this.rows<KnowledgeBaseRow>(
      `SELECT * FROM chat_knowledge_bases WHERE user_id = ?1 ORDER BY name COLLATE NOCASE`,
      this.userId,
    )
    return list.map(toKnowledgeBase)
  }

async getKnowledgeBase(id: string): Promise<KnowledgeBase | null> {
    const row = await this.one<KnowledgeBaseRow>(
      `SELECT * FROM chat_knowledge_bases WHERE user_id = ?1 AND id = ?2`, this.userId, id,
    )
    return row ? toKnowledgeBase(row) : null
  }

async findKnowledgeBaseByName(name: string): Promise<KnowledgeBase | null> {
    const row = await this.one<KnowledgeBaseRow>(
      `SELECT * FROM chat_knowledge_bases WHERE user_id = ?1 AND lower(name) = lower(?2) LIMIT 1`,
      this.userId, name.trim(),
    )
    return row ? toKnowledgeBase(row) : null
  }

async createKnowledgeBase(input: {
    name: string
    description?: string
    includeScope?: string[]
    excludeScope?: string[]
  }): Promise<KnowledgeBase> {
    const id = newId()
    const at = Date.now()
    const name = input.name.trim()
    const description = input.description ?? ''
    const includeScope = input.includeScope ?? []
    const excludeScope = input.excludeScope ?? []
    await this.write(
      `INSERT INTO chat_knowledge_bases
         (id, user_id, name, description, include_scope, exclude_scope, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)`,
      id, name, description, JSON.stringify(includeScope), JSON.stringify(excludeScope), at, at,
    )
    return { id, name, description, includeScope, excludeScope, createdAt: at, updatedAt: at }
  }

async updateKnowledgeBase(id: string, patch: {
    name?: string
    description?: string
    includeScope?: string[]
    excludeScope?: string[]
  }): Promise<KnowledgeBase | null> {
    const fields: (readonly [string, unknown])[] = []
    if (patch.name !== undefined) fields.push(['name', patch.name.trim()])
    if (patch.description !== undefined) fields.push(['description', patch.description])
    if (patch.includeScope !== undefined) fields.push(['include_scope', JSON.stringify(patch.includeScope)])
    if (patch.excludeScope !== undefined) fields.push(['exclude_scope', JSON.stringify(patch.excludeScope)])
    fields.push(['updated_at', Date.now()])
    const changes = await this.partialUpdate('chat_knowledge_bases', id, fields)
    return changes ? await this.getKnowledgeBase(id) : null
  }

async deleteKnowledgeBase(id: string): Promise<void> {
    await this.write(`DELETE FROM chat_knowledge_bases WHERE user_id = ?1 AND id = ?2`, id)
  }

async listAutomations(): Promise<Automation[]> {
    const list = await this.rows<AutomationRow>(
      `SELECT * FROM chat_automations WHERE user_id = ?1
        ORDER BY enabled DESC, (next_run IS NULL), next_run ASC, created_at DESC`,
      this.userId,
    )
    return list.flatMap(toAutomation)
  }

async getAutomation(id: string): Promise<Automation | null> {
    const r = await this.one<AutomationRow>(`SELECT * FROM chat_automations WHERE user_id = ?1 AND id = ?2`, this.userId, id)
    return r ? (toAutomation(r)[0] ?? null) : null
  }

async insertAutomation(input: {
    name: string
    kind: AutomationKind
    message: string
    schedule: ScheduleSpec
    enabled: boolean
    status: AutomationStatus
    nextRun: number | null
    targetFolderId: string | null
    targetNoteId: string | null
  }): Promise<Automation> {
    const id = newId()
    const at = Date.now()
    await this.write(
      `INSERT INTO chat_automations
         (id, user_id, name, kind, message, schedule, enabled, status, next_run, run_count,
          target_folder_id, target_note_id, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, ?10, ?11, ?12, ?13)`,
      id, input.name, input.kind, input.message, JSON.stringify(input.schedule),
      input.enabled ? 1 : 0, input.status, input.nextRun,
      input.targetFolderId, input.targetNoteId, at, at,
    )
    return {
      id,
      name: input.name,
      kind: input.kind,
      message: input.message,
      schedule: input.schedule,
      enabled: input.enabled,
      status: input.status,
      nextRun: input.nextRun,
      lastRun: null,
      lastResult: null,
      lastError: null,
      runCount: 0,
      targetFolderId: input.targetFolderId,
      targetNoteId: input.targetNoteId,
      createdAt: at,
      updatedAt: at,
    }
  }

async updateAutomation(
    id: string,
    patch: Partial<{
      name: string
      message: string
      schedule: ScheduleSpec
      enabled: boolean
      status: AutomationStatus
      nextRun: number | null
      lastRun: number | null
      lastResult: string | null
      lastError: string | null
      runCount: number
      claimedAt: number | null
    }>,
  ): Promise<void> {
    const sets: string[] = []
    const binds: unknown[] = [this.userId]
    const assign = (column: string, value: unknown) => {
      binds.push(value)
      sets.push(`${column} = ?${binds.length}`)
    }
    if (patch.name !== undefined) assign('name', patch.name)
    if (patch.message !== undefined) assign('message', patch.message)
    if (patch.schedule !== undefined) assign('schedule', JSON.stringify(patch.schedule))
    if (patch.enabled !== undefined) assign('enabled', patch.enabled ? 1 : 0)
    if (patch.status !== undefined) assign('status', patch.status)
    if (patch.nextRun !== undefined) assign('next_run', patch.nextRun)
    if (patch.lastRun !== undefined) assign('last_run', patch.lastRun)
    if (patch.lastResult !== undefined) assign('last_result', patch.lastResult)
    if (patch.lastError !== undefined) assign('last_error', patch.lastError)
    if (patch.runCount !== undefined) assign('run_count', patch.runCount)
    if (patch.claimedAt !== undefined) assign('claimed_at', patch.claimedAt)
    assign('updated_at', Date.now())
    binds.push(id)
    await this.db.prepare(
      `UPDATE chat_automations SET ${sets.join(', ')} WHERE user_id = ?1 AND id = ?${binds.length}`,
    ).bind(...binds).run()
  }

async deleteAutomation(id: string): Promise<void> {
    await this.write(`DELETE FROM chat_automations WHERE user_id = ?1 AND id = ?2`, id)
  }

async startRun(automation: Automation): Promise<string> {
    const id = newId()
    await this.write(
      `INSERT INTO chat_runs (id, user_id, automation_id, automation_name, started_at, status)
       VALUES (?2, ?1, ?3, ?4, ?5, 'running')`,
      id, automation.id, automation.name, Date.now(),
    )
    return id
  }

async finishRun(
    runId: string,
    status: AutomationRun['status'],
    result: string | null,
    error: string | null,
    noteId: string | null = null,
  ): Promise<void> {
    await this.write(
      `UPDATE chat_runs SET status = ?2, result = ?3, error = ?4, note_id = ?5, finished_at = ?6
        WHERE user_id = ?1 AND id = ?7`,
      status, result?.slice(0, 4000) ?? null, error?.slice(0, 1000) ?? null, noteId, Date.now(), runId,
    )
  }

async listRuns(limit = 30): Promise<AutomationRun[]> {
    const list = await this.rows<RunRow>(
      `SELECT * FROM chat_runs WHERE user_id = ?1 ORDER BY started_at DESC LIMIT ?2`,
      this.userId, limit,
    )
    return list.map(toRun)
  }

async pruneRuns(keep = 200): Promise<void> {
    await this.write(
      `DELETE FROM chat_runs WHERE user_id = ?1 AND id NOT IN (
         SELECT id FROM chat_runs WHERE user_id = ?1 ORDER BY started_at DESC LIMIT ?2
       )`,
      keep,
    )
  }
}
