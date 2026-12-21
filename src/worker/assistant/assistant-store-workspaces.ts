import { toKnowledgeBase } from './assistant-store-task-rows'
/** Projects, knowledge bases, automations, notifications, push and pending actions. */
import { clipToolPayload } from '@shared/assistant'
import type { AssistantCustomParam, ProjectMcpMode, AssistantNotification, AssistantToolMode, Automation, AutomationKind, AutomationRun, AutomationStatus, KnowledgeBase, PendingAction, Project } from '@shared/assistant'
import { MAX_CHAT_ATTACHMENTS } from '@shared/assistant'
import { type PendingActionStatus } from '@shared/assistant'
import { type ScheduleSpec } from '@shared/assistant-schedule'
import { chunkMarks, idChunks } from '../db/writes'
import { newId } from '../lib/id'
import { toAction, toAutomation, toNotification, toPushSubscription, toRun } from './assistant-store-automation-rows'
import { PENDING_ACTION_TTL_MS, PUSH_SUBSCRIPTION_ERROR_CHARS, PUSH_SUBSCRIPTION_FAILURE_LIMIT } from './assistant-store-constants'
import { NOTIFICATION_LINK_MAX_CHARS, Query, decodeStringList, decodeTools } from './assistant-store-core'
import { idReadChunks } from './assistant-store-maintenance'
import { projectAssistantSettings, toProject } from './assistant-store-task-rows'
import type { ActionRow, AutomationRow, NotificationRow, PushSubscriptionRow, RunRow } from './assistant-store-automation-rows'
import type { AssistantPushSubscription } from './assistant-store-constants'
import type { NewNotification } from './assistant-store-task-contracts'
import type { KnowledgeBaseRow, ProjectAssistantSettings, ProjectRow } from './assistant-store-task-rows'
import { AssistantStoreTaskDetails } from './assistant-store-task-details'
export abstract class AssistantStoreWorkspaces extends AssistantStoreTaskDetails {

  // ---------------------------------------------------------------- projects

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

  // --------------------------------------------------------- knowledge bases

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

  // ------------------------------------------------------------- automations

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

  /**
   * Closes a run's receipt.
   *
   * `noteId` names the page the run wrote, when it wrote one: a schedule that files a note every morning
   * has to be readable afterwards as "which one", and the result string is cut to make room for nothing.
   * Null is the honest value for a run that filed no page, including every failed one.
   */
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

  // ----------------------------------------------------------- notifications

  async listNotifications(opts: { unreadOnly?: boolean, limit?: number } = {}): Promise<AssistantNotification[]> {
    const q = new Query(this.userId)
    if (opts.unreadOnly) q.raw(`read_at IS NULL`)
    const limit = q.add(opts.limit ?? 50)
    const list = await this.rows<NotificationRow>(
      `SELECT * FROM chat_notifications WHERE ${q.where} ORDER BY created_at DESC LIMIT ${limit}`,
      ...q.binds,
    )
    return list.map(toNotification)
  }

  notificationInsertStatement(input: NewNotification, at = Date.now(), guard?: { reminderId: string }): {
    statement: D1PreparedStatement
    notification: AssistantNotification
  } {
    const id = input.id ?? newId()
    const title = input.title.slice(0, 200)
    const body = input.body.slice(0, 8000)
    const link = (input.link ?? '').trim().slice(0, NOTIFICATION_LINK_MAX_CHARS) || null
    const automationId = input.automationId ?? null
    const subscriptionId = input.subscriptionId ?? null
    const statement = guard
      ? this.db.prepare(
          `INSERT INTO chat_notifications (id, user_id, title, body, automation_id, link, subscription_id, created_at)
           SELECT ?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8
            WHERE EXISTS (
              SELECT 1 FROM todos_reminders WHERE user_id = ?1 AND id = ?9 AND fired_at = ?8
            )
              AND NOT EXISTS (
                SELECT 1 FROM chat_notifications WHERE user_id = ?1 AND automation_id = ?5
              )`,
        ).bind(this.userId, id, title, body, automationId, link, subscriptionId, at, guard.reminderId)
      : this.db.prepare(
          `INSERT INTO chat_notifications (id, user_id, title, body, automation_id, link, subscription_id, created_at)
           VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8)
           ON CONFLICT(user_id, id) DO NOTHING`,
        ).bind(this.userId, id, title, body, automationId, link, subscriptionId, at)
    return {
      statement,
      notification: { id, title, body, automationId, link, subscriptionId, readAt: null, createdAt: at },
    }
  }

  async createNotification(input: NewNotification): Promise<AssistantNotification> {
    const { statement, notification } = this.notificationInsertStatement(input)
    await statement.run()
    return notification
  }

  async unreadCount(): Promise<number> {
    const r = await this.one<{ n: number }>(
      `SELECT count(*) AS n FROM chat_notifications WHERE user_id = ?1 AND read_at IS NULL`,
      this.userId,
    )
    return r?.n ?? 0
  }

  /**
   * The rows this account has never been nudged about, oldest first.
   *
   * `pushed_at IS NULL` is the delivery fact and `read_at IS NULL` the reader's: a row they have opened does
   * not need a device told about it again. Ids only — a catch-up fire has no use for a title, and reading one
   * here would put the reader's text somewhere a payload could reach it. Oldest first so the backlog works
   * off the row that has waited longest, rather than the newest one being reported over and over while the
   * oldest decays out of the window unnoticed.
   */
  async listUnpushedNotificationIds(sinceAt: number, limit: number): Promise<string[]> {
    const q = new Query(this.userId)
    q.raw(`read_at IS NULL`)
      .raw(`pushed_at IS NULL`)
      .raw(`created_at >= ${q.add(sinceAt)}`)
    const list = await this.rows<{ id: string }>(
      `SELECT id FROM chat_notifications WHERE ${q.where} ORDER BY created_at LIMIT ${q.add(limit)}`,
      ...q.binds,
    )
    return list.map((row) => row.id)
  }

  /**
   * Stamps the rows a push service accepted the nudge for.
   *
   * This is the marker that makes a later catch-up fire idempotent, so it is written only after an
   * acceptance: a refusal leaves the row eligible, which is the whole point — the next fire tries again until
   * the window says the news is no longer news. Chunked because D1 bounds one statement's bind count, and a
   * tick that delivered a great many things must not fail on the way to marking them.
   */
  async markNotificationsPushed(ids: readonly string[], at = Date.now()): Promise<number> {
    let marked = 0
    for (const chunk of idReadChunks(ids)) {
      const q = new Query(this.userId)
      q.raw(`pushed_at IS NULL`).inList('id', chunk)
      // The stamped value is added last, so its number follows the id list it sits outside of in the text:
      // SQLite binds by index, and a `Query` cannot name a value it was never given.
      const stamp = q.add(at)
      marked += await this.runScoped(
        `UPDATE chat_notifications SET pushed_at = ${stamp} WHERE ${q.where}`,
        ...q.binds,
      )
    }
    return marked
  }

  async markRead(id?: string): Promise<void> {
    if (id) {
      await this.write(`UPDATE chat_notifications SET read_at = ?2 WHERE user_id = ?1 AND id = ?3`, Date.now(), id)
      return
    }
    await this.write(`UPDATE chat_notifications SET read_at = ?2 WHERE user_id = ?1 AND read_at IS NULL`, Date.now())
  }

  async deleteNotification(id: string): Promise<void> {
    await this.write(`DELETE FROM chat_notifications WHERE user_id = ?1 AND id = ?2`, id)
  }

  // ----------------------------------------------------- push subscriptions

  /**
   * One browser device's Web Push subscription.
   *
   * `endpoint`, `p256dh` and `auth` are a credential triple: together they are the ability to place a
   * notification on that device, so this record is never handed to an export, a share or a log line. The
   * route that lists subscriptions returns a redacted description of each, and `describeEndpoint` in
   * `push.ts` is what turns one into text that is safe to store in `lastError`.
   */
  async upsertPushSubscription(input: { endpoint: string, p256dh: string, auth: string }): Promise<AssistantPushSubscription> {
    const id = newId()
    // A renewed subscription overwrites its own keys and clears the failure ledger: the browser re-subscribing
    // at the same endpoint is evidence the device is still there, and a count carried over from the old keys
    // would delete a working subscription on the fifth send after the reader had just asked to be notified.
    // The conflict target is the account-qualified unique index, so two accounts can never overwrite
    // each other's row even if a push service ever handed out the same endpoint string twice.
    await this.write(
      `INSERT INTO chat_push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at, failures, last_error)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, 0, NULL)
       ON CONFLICT(user_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
         failures = 0, last_error = NULL`,
      id, input.endpoint, input.p256dh, input.auth, Date.now(),
    )
    const row = await this.one<PushSubscriptionRow>(
      `SELECT * FROM chat_push_subscriptions WHERE user_id = ?1 AND endpoint = ?2`,
      this.userId, input.endpoint,
    )
    if (!row) throw new Error('the push subscription write produced no row')
    return toPushSubscription(row)
  }

  async listPushSubscriptions(): Promise<AssistantPushSubscription[]> {
    const q = new Query(this.userId)
    const list = await this.rows<PushSubscriptionRow>(
      `SELECT * FROM chat_push_subscriptions WHERE ${q.where} ORDER BY created_at`,
      ...q.binds,
    )
    return list.map(toPushSubscription)
  }

  /** Drops one endpoint of this account, and answers whether anything was there to drop. */
  async deletePushSubscription(endpoint: string): Promise<boolean> {
    return await this.write(`DELETE FROM chat_push_subscriptions WHERE user_id = ?1 AND endpoint = ?2`, endpoint) > 0
  }

  /**
   * Drops one of this account's rows by its id, and answers whether anything was there to drop.
   *
   * The endpoint form above is what a send has to use — the sender holds the credential and no id — but a
   * surface may not be handed a credential just to let a reader remove their own device, and the redacted
   * list it can read carries only the head of each endpoint. This is the delete that list is answered from:
   * the row's own id, and the account it belongs to, and nothing else. An id that names another account's
   * row matches no row here and returns false, so the caller says 404 without ever telling the reader whose
   * row it was not.
   */
  async deletePushSubscriptionById(id: string): Promise<boolean> {
    return await this.write(`DELETE FROM chat_push_subscriptions WHERE user_id = ?1 AND id = ?2`, id) > 0
  }

  /**
   * Records a send this subscription refused, and drops it once refusals have made it worthless.
   *
   * The caller passes text already safe to keep: an endpoint never belongs in `last_error`, because a
   * database dump or a support screenshot of this column would otherwise carry a live credential. A
   * refusal that reaches the limit is not a subscription to keep trying — the device has said nothing for
   * five sends, and a row that cannot be delivered to is only a leak waiting to be read.
   */
  async notePushFailure(endpoint: string, error: string): Promise<{ failures: number, dropped: boolean }> {
    const touched = await this.write(
      `UPDATE chat_push_subscriptions SET failures = failures + 1, last_error = ?2 WHERE user_id = ?1 AND endpoint = ?3`,
      error.slice(0, PUSH_SUBSCRIPTION_ERROR_CHARS), endpoint,
    )
    if (!touched) return { failures: 0, dropped: false }
    const row = await this.one<{ failures: number }>(
      `SELECT failures FROM chat_push_subscriptions WHERE user_id = ?1 AND endpoint = ?2`,
      this.userId, endpoint,
    )
    const failures = row?.failures ?? 0
    if (failures < PUSH_SUBSCRIPTION_FAILURE_LIMIT) return { failures, dropped: false }
    await this.deletePushSubscription(endpoint)
    return { failures, dropped: true }
  }

  // --------------------------------------------------------- pending actions

  async createPendingAction(input: {
    conversationId: string, tool: string, targetId: string, targetLabel: string,
    /** Kept so an external call can be replayed after the reader approves it. */
    args?: Record<string, unknown>
  }): Promise<PendingAction> {
    const id = newId()
    const at = Date.now()
    const expires = at + PENDING_ACTION_TTL_MS
    const label = input.targetLabel.slice(0, 300)
    await this.write(
      `INSERT INTO chat_pending_actions
         (id, user_id, conversation_id, tool, target_id, target_label, args, status, created_at, expires_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, 'pending', ?8, ?9)`,
      id, input.conversationId, input.tool, input.targetId, label, JSON.stringify(input.args ?? {}), at, expires,
    )
    return {
      id,
      tool: input.tool,
      conversationId: input.conversationId,
      targetId: input.targetId,
      targetLabel: label,
      args: input.args ?? {},
      status: 'pending',
      error: null,
      createdAt: at,
      expiresAt: expires,
    }
  }

  async getPendingAction(id: string): Promise<PendingAction | null> {
    const r = await this.one<ActionRow>(
      `SELECT * FROM chat_pending_actions WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return r ? toAction(r) : null
  }

  /** Claims a pending action exactly once; false means another press already handled it. */
  async claimPendingAction(id: string, status: 'approved' | 'cancelled'): Promise<boolean> {
    return await this.write(
      `UPDATE chat_pending_actions SET status = ?2, resolved_at = ?3
         WHERE user_id = ?1 AND id = ?4 AND status = 'pending'`,
      status, Date.now(), id,
    ) > 0
  }

  async resolvePendingAction(id: string, patch: { status: PendingActionStatus, error?: string | null }): Promise<void> {
    await this.write(
      `UPDATE chat_pending_actions SET status = ?2, error = ?3, resolved_at = ?4 WHERE user_id = ?1 AND id = ?5`,
      patch.status, patch.error ?? null, Date.now(), id,
    )
  }

  /**
   * Current state of every action a conversation holds.
   *
   * A stored tool part carries the approval as it looked when that turn ended; without this the card
   * would keep offering Approve after the reader pressed it, or after it expired.
   */
  async actionStatesForConversation(conversationId: string): Promise<Map<string, PendingAction>> {
    const list = await this.rows<ActionRow>(
      `SELECT * FROM chat_pending_actions WHERE user_id = ?1 AND conversation_id = ?2`,
      this.userId, conversationId,
    )
    const out = new Map<string, PendingAction>()
    for (const r of list) {
      const action = toAction(r)
      out.set(action.id, action)
    }
    return out
  }

  /** Rewrites one tool entry inside a stored message's `tools` JSON. */
  async attachActionToMessage(messageId: string, toolId: string, action: PendingAction, result?: string): Promise<void> {
    const r = await this.one<{ tools: string | null }>(
      `SELECT tools FROM chat_messages WHERE user_id = ?1 AND id = ?2`,
      this.userId, messageId,
    )
    if (!r) return
    const tools = decodeTools(r.tools).map((tool) => (tool.id === toolId
      ? { ...tool, approval: action, ...(result ? { result: clipToolPayload(result) } : {}) }
      : tool))
    await this.write(`UPDATE chat_messages SET tools = ?2 WHERE user_id = ?1 AND id = ?3`, JSON.stringify(tools), messageId)
  }

  /**
   * Marks the tool results older than the newest `keepRecent` answers as pruned.
   *
   * The row keeps the payload — the reader may still want to read what a tool found — and only a flag
   * changes, which is what the context builder reads. Nothing is deleted, so this is reversible by
   * editing one JSON blob rather than by restoring a backup.
   */
  async pruneToolResults(conversationId: string, keepRecent: number): Promise<number> {
    const rows = await this.rows<{ id: string, tools: string | null }>(
      `SELECT id, tools FROM chat_messages
        WHERE user_id = ?1 AND conversation_id = ?2 AND role = 'assistant' AND tools IS NOT NULL
        ORDER BY created_at DESC, id DESC LIMIT 200`,
      this.userId, conversationId,
    )
    let changed = 0
    for (const row of rows.slice(Math.max(0, keepRecent))) {
      const tools = decodeTools(row.tools)
      if (!tools.length || tools.every((tool) => tool.pruned)) continue
      const next = tools.map((tool) => (tool.status === 'running' ? tool : { ...tool, pruned: true }))
      await this.write(`UPDATE chat_messages SET tools = ?2 WHERE user_id = ?1 AND id = ?3`, JSON.stringify(next), row.id)
      changed += 1
    }
    return changed
  }

  /**
   * Add files to an answer that has already been filed.
   *
   * The approval path is the only caller: a tool that drew a picture ran a minute after the turn it
   * belongs to was written, so there is no `addMessage` left to carry the id. Merged rather than replaced,
   * because an answer may already carry files, and deduped because approving twice must not list the same
   * one twice.
   */
  async appendMessageAttachments(messageId: string, ids: readonly string[]): Promise<void> {
    if (!ids.length) return
    const row = await this.one<{ attachments: string | null }>(
      `SELECT attachments FROM chat_messages WHERE user_id = ?1 AND id = ?2`,
      this.userId, messageId,
    )
    if (!row) return
    const merged = [...new Set([...decodeStringList(row.attachments), ...ids])].slice(0, MAX_CHAT_ATTACHMENTS)
    await this.write(`UPDATE chat_messages SET attachments = ?2 WHERE user_id = ?1 AND id = ?3`, JSON.stringify(merged), messageId)
  }

  /** Which message holds a proposal, so approving it can refresh the right bubble. */
  async messageForAction(actionId: string): Promise<{ messageId: string, toolId: string } | null> {
    const list = await this.rows<{ id: string, tools: string | null }>(
      `SELECT id, tools FROM chat_messages WHERE user_id = ?1 AND tools LIKE ?2`,
      this.userId, `%${actionId}%`,
    )
    for (const r of list) {
      for (const tool of decodeTools(r.tools)) {
        if (tool.approval?.id === actionId) return { messageId: r.id, toolId: tool.id }
      }
    }
    return null
  }
}
