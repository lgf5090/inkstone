
import { parseAssistantIcon } from '@shared/assistant-icons'
import type { AssistantCursorCommand, CursorCommandExecution, AssistantModel, AssistantTurnScope, AssistantSkill, AssistantReasoning } from '@shared/assistant'
import { cosineSimilarityPrecomputed, decodeVector } from '../mcp/ai-search'
import { type ChatAttachment } from '@shared/assistant'
import { ASSISTANT_PROTOCOLS, DEFAULT_ASSISTANT_SETTINGS, type AssistantProtocol } from '@shared/assistant'
import { MAX_BATCH_STATEMENTS } from '../db/writes'
import { newId } from '../lib/id'
import { curatedModelLimits } from './vendor-model-limits'
import { toCursorCommand } from './assistant-store-chat-rows'
import { Query, containsPattern, decodeStringList, pickEnum } from './assistant-store-core'
import { idReadChunks } from './assistant-store-maintenance'
import { MODEL_SELECT_COLUMNS, SKILL_SELECT_COLUMNS, toChatAttachment, toModel, toSkill } from './assistant-store-model-rows'
import { MODEL_UPDATES } from './assistant-store-task-contracts'
import type { CursorCommandRow } from './assistant-store-chat-rows'
import type { ChatAttachmentRow, ModelRow, SkillRow } from './assistant-store-model-rows'
import type { ProviderRow } from './assistant-store-provider-rows'
import type { ModelPatch } from './assistant-store-task-contracts'
import { AssistantStoreTelemetry } from './assistant-store-telemetry'
export abstract class AssistantStoreCatalog extends AssistantStoreTelemetry {

  /**
   * Everything a vendor's own listing endpoint needs, read in one go.
   *
   * `PROVIDER_COLUMNS` deliberately leaves the ciphertext out of every listing, so this reads the row the
   * way `providerRecord` does and hands a decrypted key only to the caller that is about to make a vetted
   * outbound request with it.
   */
  async vendorAccess(id: string): Promise<{ protocol: AssistantProtocol, baseUrl: string, apiKey: string } | null> {
    const row = await this.one<ProviderRow>(
      `SELECT id, label, protocol, base_url, endpoints, reasoning_dialect, key_ciphertext, key_hint, key_last_used_at, sticky, created_at, updated_at
         FROM chat_providers WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    if (!row) return null
    // The listing goes through the same ring a turn does, so a provider whose first key is spent can
    // still be listed with the one that works.
    const picked = await this.pickProviderKey(row)
    return {
      protocol: pickEnum(row.protocol, ASSISTANT_PROTOCOLS, 'openai'),
      baseUrl: row.base_url,
      apiKey: picked?.key ?? '',
    }
  }

  // ------------------------------------------------------------------ models

  async listModels(): Promise<AssistantModel[]> {
    const list = await this.rows<ModelRow>(
      `SELECT ${MODEL_SELECT_COLUMNS}
         FROM chat_models WHERE user_id = ?1 ORDER BY position, label`,
      this.userId,
    )
    return list.map(toModel)
  }

  async getModel(id: string): Promise<AssistantModel | null> {
    const r = await this.one<ModelRow>(
      `SELECT ${MODEL_SELECT_COLUMNS}
         FROM chat_models WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return r ? toModel(r) : null
  }

  async createModel(input: {
    providerId: string
    model: string
    label?: string
    icon?: string
    temperature?: number | null
    maxOutputTokens?: number | null
    reasoning?: AssistantReasoning
    contextTokens?: number | null
    vision?: boolean
    protocol?: AssistantProtocol | null
    /** What the vendor's own listing said this model can hold, when it published a number. */
    vendorContextTokens?: number | null
    vendorMaxOutputTokens?: number | null
  }): Promise<AssistantModel> {
    const id = newId()
    const positionRow = await this.one<{ n: number }>(
      `SELECT COALESCE(MAX(position), 0) + 1 AS n FROM chat_models WHERE user_id = ?1`,
      this.userId,
    )
    const temperature = input.temperature ?? DEFAULT_ASSISTANT_SETTINGS.temperature
    // Left as the reader typed it, including unset: writing the account's ceiling in here would claim
    // this model had a number of its own, and a later raise of the account's ceiling would not reach it.
    const maxOutputTokens = input.maxOutputTokens ?? null
    const label = input.label ?? input.model
    const icon = parseAssistantIcon(input.icon)
    const reasoning = input.reasoning ?? 'auto'
    const contextTokens = input.contextTokens ?? null
    const vision = input.vision ?? true
    // What the vendor's published numbers say about the id being written down, learned the moment the row
    // is made. A number the vendor published for *this* model beats the bundled table, which is only a
    // guess about a name; the table is all an OpenAI or Anthropic row can get, since neither listing
    // carries limits at all. An id neither one speaks for keeps null rather than a guess: a made-up
    // ceiling would cut the editor's ladder and warn about a number nobody stated.
    const published = curatedModelLimits(input.model)
    const vendorContextTokens = input.vendorContextTokens ?? published.contextTokens
    const vendorMaxOutputTokens = input.vendorMaxOutputTokens ?? published.maxOutputTokens
    await this.write(
      `INSERT INTO chat_models (id, user_id, provider_id, model, label, icon, temperature, max_output_tokens, reasoning, context_tokens, vendor_context_tokens, vendor_max_output_tokens, vision, enabled, position, protocol)
       VALUES (?2, ?1, ?3, ?4, ?5, ?15, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ?14)`,
      id, input.providerId, input.model, label, temperature, maxOutputTokens, reasoning, contextTokens,
      vendorContextTokens, vendorMaxOutputTokens, vision ? 1 : 0, positionRow?.n ?? 1,
      input.protocol ?? null, icon,
    )
    // The columns keep their defaults, so the object handed back says the same thing the row does.
    return {
      id, providerId: input.providerId, model: input.model, label, icon, temperature, maxOutputTokens,
      reasoning, contextTokens, vision, enabled: true,
      vendorContextTokens, vendorMaxOutputTokens,
      purpose: 'chat', kind: 'text', supportsTools: true, noTools: false, maxInputTokens: null, modalities: [], topP: null, customParams: [],
      protocol: input.protocol ?? null,
      fallbackModelId: null,
      inputPrice: null, outputPrice: null, priceCurrency: '',
      pricePeriods: [],
    }
  }

  async updateModel(
    id: string,
    patch: ModelPatch,
  ): Promise<AssistantModel | null> {
    const fields: (readonly [string, unknown])[] = []
    for (const entry of MODEL_UPDATES) {
      // Absent means untouched. Null is a value the caller wrote, and the bind above is what stores it.
      if (patch[entry.key] === undefined) continue
      fields.push([entry.column, entry.bind(patch)])
    }
    // Nothing named is nothing to write, so the row is handed back as it stands — and a model that is not
    // this account's is still the caller's 404.
    if (!fields.length) return await this.getModel(id)
    const changes = await this.partialUpdate('chat_models', id, fields)
    // Read back instead of assembled from a merge made before the write: a toggle that landed in between
    // belongs to the row now, and the reply has to say what the reader's screen will show next.
    return changes ? await this.getModel(id) : null
  }

  /**
   * Removes a model, and the spare references that pointed at it.
   *
   * A deleted model cannot answer, so a chain that still names it would stop one model short of where the
   * reader thought it went. Clearing the column here keeps the fallback list honest; the chain would skip
   * a dangling name anyway, but the editor would go on showing a spare that no longer exists.
   */
  async deleteModel(id: string): Promise<void> {
    await this.write(`UPDATE chat_models SET fallback_model_id = NULL WHERE user_id = ?1 AND fallback_model_id = ?2`, id)
    await this.write(`DELETE FROM chat_models WHERE user_id = ?1 AND id = ?2`, id)
  }

  /**
   * The reader's own attachment rows, in the order they were asked for.
   *
   * The chat composer names files by id, so this is the one place that decides whether an id in a
   * request belongs to this account: a row that is not the reader's simply never appears, and the
   * caller says so in the transcript rather than pretending the file arrived.
   */
  async attachmentsFor(ids: readonly string[]): Promise<{ id: string, user_id: string, filename: string, mime: string, size: number, storage: string }[]> {
    if (!ids.length) return []
    type AttachmentFileRow = { id: string, user_id: string, filename: string, mime: string, size: number, storage: string }
    const rows: AttachmentFileRow[] = []
    // Chunked rather than cut off at some count: the list is as long as the caller's request, and a
    // reader who asked for twenty files gets twenty rows or none of them is silently missing.
    for (const chunk of idReadChunks(ids)) {
      const q = new Query(this.userId)
      q.inList('id', chunk)
      rows.push(...await this.rows<AttachmentFileRow>(
        `SELECT id, user_id, filename, mime, size, storage FROM attachments WHERE ${q.where}`,
        ...q.binds,
      ))
    }
    const order = new Map(ids.map((id, index) => [id, index]))
    return rows.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0))
  }

  // ------------------------------------------------------- chat attachments

  /** A row for one uploaded file. The key is the reader's own R2 path, written by the caller. */
  async chatAttachmentUsage(): Promise<{ bytes: number, count: number }> {
    const row = await this.one<{ bytes: number | null, file_count: number | null }>(
      `SELECT bytes, file_count FROM chat_attachment_usage WHERE user_id = ?1`,
      this.userId,
    )
    return { bytes: row?.bytes ?? 0, count: row?.file_count ?? 0 }
  }

  async createChatAttachment(input: {
    id: string
    kind: 'image' | 'file'
    filename: string
    mime: string
    size: number
    key: string
    /** The words the bytes carry but the worker cannot read — a PDF's text layer, read in the browser. */
    extractedText?: string
  }): Promise<ChatAttachment> {
    const at = Date.now()
    await this.write(
      `INSERT INTO chat_attachments (user_id, id, kind, filename, mime, size, key, extracted_text, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
      input.id, input.kind, input.filename, input.mime, input.size, input.key, input.extractedText ?? null, at,
    )
    return { id: input.id, kind: input.kind, filename: input.filename, mime: input.mime, size: input.size, key: input.key, createdAt: at }
  }

  /**
   * The text a document's own bytes could not be decoded into, by attachment id.
   *
   * Kept out of {@link chatAttachments} because it is model-facing prompt fuel, not a field the client
   * renders, and a whole PDF's text has no business riding in a list response.
   */
  async chatAttachmentTexts(ids: readonly string[]): Promise<Map<string, string>> {
    if (!ids.length) return new Map()
    // Chunked, not clamped: `MAX_CHAT_ATTACHMENTS` is how many files a turn may *hang*, and a row restored
    // from a backup can legitimately name more than that. Reading only the first eight handed the model a
    // turn with files in it and no word about the ones that went missing.
    const out = new Map<string, string>()
    for (const chunk of idReadChunks(ids)) {
      const q = new Query(this.userId)
      q.inList('id', chunk)
      const rows = await this.rows<{ id: string, extracted_text: string | null }>(
        `SELECT id, extracted_text FROM chat_attachments WHERE ${q.where}`,
        ...q.binds,
      )
      for (const row of rows) if (row.extracted_text) out.set(row.id, row.extracted_text)
    }
    return out
  }

  /**
   * The reader's own attachment rows, in the order they were named.
   *
   * The list is a batch read, not one turn: the conversation route hands over the ids of every chip on
   * the page it is answering with, so the per-message ceiling (`MAX_CHAT_ATTACHMENTS`, enforced where a
   * turn is written) does not belong here — it would drop files the reader can see in the row and cut
   * the transcript down without a word. Chunking by {@link ID_READ_BATCH} is the bound that does apply.
   */
  async chatAttachments(ids: readonly string[]): Promise<ChatAttachment[]> {
    if (!ids.length) return []
    const rows: ChatAttachmentRow[] = []
    for (const chunk of idReadChunks(ids)) {
      const q = new Query(this.userId)
      q.inList('id', chunk)
      rows.push(...await this.rows<ChatAttachmentRow>(
        `SELECT id, kind, filename, mime, size, key, created_at FROM chat_attachments WHERE ${q.where}`,
        ...q.binds,
      ))
    }
    const order = new Map(ids.map((id, index) => [id, index]))
    return rows
      .map(toChatAttachment)
      .sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0))
  }

  /**
   * Removes one uploaded file, and every turn's reference to it, in as few batches as the ceiling allows.
   *
   * The row and its bytes are not the whole of it. A message that named the file in its `attachments` array
   * goes on showing a chip for a file that no longer resolves, and the transcript then claims a turn carried
   * something the account no longer owns — so the rewrite is part of the delete rather than a caller's
   * follow-up. D1 gives no transaction to roll back with, and a batch is the one thing that either lands
   * together or not at all: the rewrites and the row removal share a statement batch whenever they fit in
   * {@link MAX_BATCH_STATEMENTS}, which they do for any file a reader has actually attached to a handful of
   * turns. Past that ceiling the rewrites go first and the row last, so a failure partway through leaves the
   * file still there — the reverse order is the one that would leave a turn pointing at nothing.
   *
   * The caller may therefore drop the object from the bucket once this returns: by then nothing this account
   * owns names it.
   */
  async deleteChatAttachment(id: string): Promise<{ removed: ChatAttachment | null, strippedTurns: number }> {
    const [row] = await this.chatAttachments([id])
    if (!row) return { removed: null, strippedTurns: 0 }
    // The id is validated by the caller before it reaches here, and `requiredId`'s charset carries no LIKE
    // metacharacter, so the pattern below can only ever over-match — which the parse-and-filter step sorts
    // out. Scanning this account's messages is the price of a delete that has to find every turn naming the
    // file, and a delete is not a path a reader walks often.
    const referrers = await this.rows<{ id: string, attachments: string | null }>(
      `SELECT id, attachments FROM chat_messages WHERE user_id = ?1 AND attachments LIKE ?2`,
      this.userId, `%${id}%`,
    )
    const rewrites: D1PreparedStatement[] = []
    for (const message of referrers) {
      const before = decodeStringList(message.attachments)
      const kept = before.filter((entry) => entry !== id)
      if (kept.length === before.length) continue
      rewrites.push(this.db
        .prepare(`UPDATE chat_messages SET attachments = ?2 WHERE user_id = ?1 AND id = ?3`)
        .bind(this.userId, JSON.stringify(kept), message.id))
    }
    const removal = this.db
      .prepare(`DELETE FROM chat_attachments WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id)
    // One transaction for the ordinary case. Past the ceiling the rewrites are split, and the row goes with
    // the last chunk: every turn that named the file has stopped naming it before the file can be missed.
    const batches: D1PreparedStatement[][] = []
    for (let start = 0; start < rewrites.length; start += MAX_BATCH_STATEMENTS - 1) {
      batches.push(rewrites.slice(start, start + MAX_BATCH_STATEMENTS - 1))
    }
    if (!batches.length) batches.push([])
    batches[batches.length - 1]!.push(removal)
    for (const batch of batches) await this.db.batch(batch)
    return { removed: row, strippedTurns: rewrites.length }
  }

  // ------------------------------------------------------------------- skills

  // The rows live in `chat_prompts`, the name the table shipped under; the surface was renamed to skills
  // and the storage name was not (see the note in `assistant/schema.ts`). One name for one concept in
  // every statement below, so the mismatch is read once here rather than puzzled over at each query.

  /** The reader's saved skills, newest first; `group` narrows to one folder of them. */
  async listSkills(options: { query?: string, group?: string, limit?: number } = {}): Promise<AssistantSkill[]> {    const q = new Query(this.userId)
    if (options.group) q.eq(`group_name`, options.group)
    if (options.query) {
      const pattern = q.add(containsPattern(options.query))
      const inBody = q.add(containsPattern(options.query))
      q.raw(`(title LIKE ${pattern} ESCAPE '\\' OR content LIKE ${inBody} ESCAPE '\\')`)
    }
    const limitBind = q.add(options.limit ?? 200)
    const list = await this.rows<SkillRow>(
      `SELECT ${SKILL_SELECT_COLUMNS} FROM chat_prompts
        WHERE ${q.where} ORDER BY updated_at DESC LIMIT ${limitBind}`,
      ...q.binds,
    )
    return list.map(toSkill)
  }

  async getSkill(id: string): Promise<AssistantSkill | null> {
    const r = await this.one<SkillRow>(
      `SELECT ${SKILL_SELECT_COLUMNS}
         FROM chat_prompts WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return r ? toSkill(r) : null
  }

  async insertSkill(input: {
    title: string, content: string, group?: string, icon?: string,
    tools?: string[], scopes?: AssistantTurnScope[], modelId?: string | null,
    kind?: 'prompt' | 'skill', description?: string, loadMode?: 'full' | 'on_demand',
    enabled?: boolean, source?: 'user' | 'builtin' | 'github',
  }): Promise<AssistantSkill> {
    const id = newId()
    const at = Date.now()
    const group = input.group?.trim() ?? ''
    const icon = input.icon?.trim() ?? ''
    const tools = input.tools ?? []
    const scopes = input.scopes ?? []
    const modelId = input.modelId ?? null
    const kind = input.kind === 'skill' ? 'skill' : 'prompt'
    const description = input.description?.trim() ?? ''
    const loadMode = input.loadMode === 'on_demand' ? 'on_demand' : 'full'
    const enabled = input.enabled !== false
    const source = input.source === 'builtin' || input.source === 'github' ? input.source : 'user'
    await this.write(
      `INSERT INTO chat_prompts (id, user_id, title, content, group_name, tools, scopes, model_id, icon, kind, description, load_mode, enabled, source, position, created_at, updated_at)
       VALUES (?2, ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)`,
      id, input.title, input.content, group, JSON.stringify(tools), JSON.stringify(scopes), modelId, icon,
      kind, description, loadMode, enabled ? 1 : 0, source, at, at,
    )
    return {
      id, title: input.title, content: input.content, group, icon, tools, scopes, modelId,
      kind, description, loadMode, enabled, source, position: at,
      createdAt: at, updatedAt: at,
    }
  }

  async updateSkill(id: string, patch: {
    title?: string, content?: string, group?: string, icon?: string,
    tools?: string[], scopes?: AssistantTurnScope[], modelId?: string | null,
    kind?: 'prompt' | 'skill', description?: string, loadMode?: 'full' | 'on_demand',
    enabled?: boolean, source?: 'user' | 'builtin' | 'github',
  }): Promise<AssistantSkill | null> {
    const existing = await this.getSkill(id)
    if (!existing) return null
    const next: AssistantSkill = {
      ...existing,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      ...(patch.group !== undefined ? { group: patch.group } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.tools !== undefined ? { tools: patch.tools } : {}),
      ...(patch.scopes !== undefined ? { scopes: patch.scopes } : {}),
      ...(patch.modelId !== undefined ? { modelId: patch.modelId } : {}),
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.loadMode !== undefined ? { loadMode: patch.loadMode } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.source !== undefined ? { source: patch.source } : {}),
      updatedAt: Date.now(),
    }
    await this.write(
      `UPDATE chat_prompts SET title = ?2, content = ?3, group_name = ?4, tools = ?5, scopes = ?6,
         model_id = ?7, icon = ?8, kind = ?9, description = ?10, load_mode = ?11, enabled = ?12,
         source = ?13, updated_at = ?14
         WHERE user_id = ?1 AND id = ?15`,
      next.title, next.content, next.group, JSON.stringify(next.tools), JSON.stringify(next.scopes),
      next.modelId, next.icon, next.kind, next.description, next.loadMode, next.enabled ? 1 : 0,
      next.source, next.updatedAt, id,
    )
    return next
  }

  async deleteSkill(id: string): Promise<boolean> {
    const existing = await this.getSkill(id)
    if (!existing) return false
    await this.write(`DELETE FROM chat_prompts WHERE user_id = ?1 AND id = ?2`, id)
    return true
  }

  async listCursorCommands(): Promise<AssistantCursorCommand[]> {
    const rows = await this.rows<CursorCommandRow>(
      `SELECT id, label, instruction, execution, enabled, position, created_at, updated_at
         FROM chat_cursor_commands WHERE user_id = ?1 ORDER BY position, created_at`,
      this.userId,
    )
    return rows.map(toCursorCommand)
  }

  async createCursorCommand(input: {
    label: string
    instruction: string
    execution: CursorCommandExecution
    enabled?: boolean
    position?: number
  }): Promise<AssistantCursorCommand> {
    const id = newId()
    const at = Date.now()
    const position = input.position ?? at
    await this.write(
      `INSERT INTO chat_cursor_commands (user_id, id, label, instruction, execution, enabled, position, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`,
      id, input.label, input.instruction, input.execution, input.enabled === false ? 0 : 1, position, at,
    )
    return { id, label: input.label, instruction: input.instruction, execution: input.execution, enabled: input.enabled !== false, position, createdAt: at, updatedAt: at }
  }

  async updateCursorCommand(id: string, patch: {
    label?: string
    instruction?: string
    execution?: CursorCommandExecution
    enabled?: boolean
    position?: number
  }): Promise<AssistantCursorCommand | null> {
    const fields: (readonly [string, unknown])[] = []
    if (patch.label !== undefined) fields.push(['label', patch.label])
    if (patch.instruction !== undefined) fields.push(['instruction', patch.instruction])
    if (patch.execution !== undefined) fields.push(['execution', patch.execution])
    if (patch.enabled !== undefined) fields.push(['enabled', patch.enabled ? 1 : 0])
    if (patch.position !== undefined) fields.push(['position', patch.position])
    if (fields.length) {
      const changes = await this.partialUpdate('chat_cursor_commands', id, [...fields, ['updated_at', Date.now()]])
      if (!changes) return null
    }
    const row = await this.one<CursorCommandRow>(
      `SELECT id, label, instruction, execution, enabled, position, created_at, updated_at
         FROM chat_cursor_commands WHERE user_id = ?1 AND id = ?2`,
      this.userId, id,
    )
    return row ? toCursorCommand(row) : null
  }

  async deleteCursorCommand(id: string): Promise<boolean> {
    const changes = await this.write(`DELETE FROM chat_cursor_commands WHERE user_id = ?1 AND id = ?2`, id)
    return changes > 0
  }

  async createSubagentTask(input: {
    parentConversationId: string
    parentMessageId: string | null
    callId: string | null
    description: string
    prompt: string
    modelId: string | null
  }): Promise<string> {
    const id = newId()
    await this.write(
      `INSERT INTO chat_subagent_tasks (user_id, id, parent_conversation_id, parent_message_id, call_id, description, prompt, model_id, status, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'running', ?9)`,
      id, input.parentConversationId, input.parentMessageId, input.callId, input.description, input.prompt, input.modelId, Date.now(),
    )
    return id
  }

  async finishSubagentTask(id: string, result: { status: 'success' | 'error' | 'cancelled', result: string | null, error: string | null, toolCalls: number, tokens: number }): Promise<void> {
    await this.write(
      `UPDATE chat_subagent_tasks SET status = ?2, result = ?3, error = ?4, tool_calls = ?5, tokens = ?6, finished_at = ?7
        WHERE user_id = ?1 AND id = ?8`,
      result.status, result.result, result.error, result.toolCalls, result.tokens, Date.now(), id,
    )
  }

  /** Every attachment the reader has, newest first — the list the composer's picker walks. */
  async listChatAttachments(limit = 60): Promise<ChatAttachment[]> {
    const q = new Query(this.userId)
    const limitBind = q.add(limit)
    const rows = await this.rows<ChatAttachmentRow>(
      `SELECT id, kind, filename, mime, size, key, created_at FROM chat_attachments
        WHERE ${q.where} ORDER BY created_at DESC LIMIT ${limitBind}`,
      ...q.binds,
    )
    return rows.map(toChatAttachment)
  }

  async readerBookTitle(bookId: string): Promise<string | null> {
    const row = await this.one<{ title: string }>(`SELECT title FROM reader_books WHERE user_id = ?1 AND id = ?2`, this.userId, bookId)
    return row?.title ?? null
  }

  async replaceReaderPages(bookId: string, title: string, pages: Array<{ page: number, chunks: Array<{ text: string, vector: ArrayBuffer, norm: number }> }>): Promise<number> {
    const at = Date.now()
    let written = 0
    for (const entry of pages) {
      await this.write(`DELETE FROM chat_reader_embeddings WHERE user_id = ?1 AND book_id = ?2 AND page = ?3`, bookId, entry.page)
      for (const [chunk, piece] of entry.chunks.entries()) {
        await this.write(
          `INSERT INTO chat_reader_embeddings (user_id, book_id, page, chunk, title, text, vector, norm, indexed_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
          bookId, entry.page, chunk, title, piece.text, piece.vector, piece.norm, at,
        )
        written += 1
      }
    }
    return written
  }

  async searchReaderChunks(vector: Float32Array, norm: number, limit = 5): Promise<Array<{ bookId: string, title: string, page: number, text: string, score: number }>> {
    const rows = await this.rows<{ book_id: string, title: string, page: number, text: string, vector: ArrayBuffer, norm: number }>(
      `SELECT book_id, title, page, text, vector, norm FROM chat_reader_embeddings WHERE user_id = ?1 ORDER BY indexed_at DESC LIMIT 2000`, this.userId)
    return rows.map((row) => ({ bookId: row.book_id, title: row.title, page: row.page, text: row.text, score: cosineSimilarityPrecomputed(vector, norm, decodeVector(row.vector), row.norm) }))
      .sort((a, b) => b.score - a.score).slice(0, limit)
  }

  async deleteReaderChunks(bookId: string): Promise<void> {
    await this.write(`DELETE FROM chat_reader_embeddings WHERE user_id = ?1 AND book_id = ?2`, bookId)
  }
}
