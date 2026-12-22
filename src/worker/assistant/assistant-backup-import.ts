/** Attachment restore and backup merge orchestration. */
import { CONVERSATION_ORIGINS, clipReasoning, normalizeConversationSettings } from '@shared/assistant'
import { ASSISTANT_MEMORY_CATEGORIES, MAX_ARTIFACT_CONTENT_CHARS, MAX_ARTIFACT_TITLE_CHARS, MAX_MESSAGE_CHARS } from '@shared/assistant'
import { AssistantStore, decodeFeedback, decodeStringList, encodeFeedback } from './store'
import { chatAttachmentKind, chatObjectKey, chatSizeLimit, putChatObject, deleteChatObject, CHAT_EXTRACTED_CHAR_CAP } from './chat-files'
import { mergeImportedSettings, PRESERVED_IMPORT_SETTINGS } from './settings-policy'
import { dateValue, idValue, importProjectNotes, importProjectScope, importProjectSkills, numberOrNull, numberValue, oneOf, projectToolNames, projectToolOverrides, rows, textValue, uniqueProjectName } from './assistant-backup-support'
import { importNotificationAutomationBackup, importTodoBackup } from './assistant-backup-tasks'
import type { AssistantImportSummary } from '@shared/assistant'
export function decodeBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    return bytes
  } catch {
    return null
  }
}

export async function restoreBackupAttachments(store: AssistantStore, data: Record<string, unknown>, summary: AssistantImportSummary): Promise<Set<string>> {
  const entries = rows(data.chat_attachments)
  const encoded = data.attachment_data && typeof data.attachment_data === 'object' && !Array.isArray(data.attachment_data)
    ? data.attachment_data as Record<string, unknown>
    : {}
  const referenced = new Set<string>()
  for (const message of [...rows(data.messages), ...rows(data.answer_versions)]) {
    for (const id of decodeStringList(message.attachments)) referenced.add(id)
  }
  const ids = [...new Set([...referenced, ...entries.map((entry) => idValue(entry.id)).filter((id): id is string => id !== null)])]
  const held = await store.hasRows('chat_attachments', ids)
  const available = new Set(held)
  for (const entry of entries) {
    const id = idValue(entry.id)
    if (!id || held.has(id)) continue
    const payload = encoded[id]
    if (typeof payload !== 'string') {
      summary.skipped.push(`attachment ${id} had no bytes in the backup and was not restored`)
      continue
    }
    const bytes = decodeBase64(payload)
    if (!bytes?.length) {
      summary.skipped.push(`attachment ${id} had unreadable bytes in the backup and was not restored`)
      continue
    }
    const filename = (textValue(entry.filename, 160) || 'file').replace(/[/\\]/g, '_')
    const mime = textValue(entry.mime, 120)
    const kind = chatAttachmentKind(mime, filename)
    if (bytes.length > chatSizeLimit(kind)) {
      summary.skipped.push(`attachment ${id} was larger than the ${kind} upload limit and was not restored`)
      continue
    }
    const key = chatObjectKey(kind, store.userId, id, mime, filename)
    await putChatObject(store.env, key, bytes, mime)
    try {
      await store.importRow('chat_attachments', {
        id,
        kind,
        folder_id: idValue(entry.folder_id),
        filename,
        mime,
        size: bytes.length,
        key,
        extracted_text: textValue(entry.extracted_text, CHAT_EXTRACTED_CHAR_CAP) || null,
        is_starred: numberValue(entry.is_starred) === 1 ? 1 : 0,
        is_pinned: numberValue(entry.is_pinned) === 1 ? 1 : 0,
        tags: typeof entry.tags === 'string' ? entry.tags.slice(0, 8 * 1024) : '[]',
        created_at: numberValue(entry.created_at, Date.now()),
      })
    } catch (error) {
      await deleteChatObject(store.env, key).catch((cleanupError) => {
        console.warn('[inkstone] backup attachment cleanup failed', cleanupError instanceof Error ? cleanupError.message : 'unknown')
      })
      throw error
    }
    if (!(await store.chatAttachments([id])).length) {
      await deleteChatObject(store.env, key).catch((cleanupError) => {
        console.warn('[inkstone] backup attachment cleanup failed', cleanupError instanceof Error ? cleanupError.message : 'unknown')
      })
      summary.skipped.push(`attachment ${id} could not be recorded and was not restored`)
      continue
    }
    available.add(id)
    summary.attachments++
  }
  return available
}

/**
 * One pass per table, each row decided against the account's own copy and written in batches.
 *
 * The order is the dependency order, and it is load-bearing: a thread has to be here before its drafts,
 * messages and tag links can be, and a fork's parent before the parent column can point at it.
 */
export async function mergeBackup(store: AssistantStore, data: Record<string, unknown>, summary: AssistantImportSummary): Promise<void> {
  const { skipped } = summary
  const availableAttachments = await restoreBackupAttachments(store, data, summary)

  for (const project of rows(data.projects)) {
    const id = idValue(project.id)
    if (!id) continue
    const updatedAt = numberValue(project.updated_at, Date.now())
    const name = textValue(project.name, 200) || 'Untitled'
    // What makes a project a context rather than a folder. A brief is read every turn in it, so it
    // gets the same ceiling the route that writes one does; the folders are re-checked against this
    // notebook, because another deployment's folder ids mean nothing here.
    const instructions = textValue(project.instructions, MAX_MESSAGE_CHARS)
    const noteScope = await importProjectScope(store, project.note_scope)
    const noteIds = await importProjectNotes(store, project.note_ids)
    const excludeScope = await importProjectScope(store, project.exclude_scope)
    const skillIds = await importProjectSkills(store, project.skill_ids)
    const tools = projectToolNames(project.tools)
    const toolOverrides = projectToolOverrides(project.tool_overrides)
    const icon = textValue(project.icon, 4096)
    const toolsLimited = numberValue(project.tools_limited) === 1
    const focusSync = project.focus_sync === undefined ? true : numberValue(project.focus_sync) === 1
    const timeAware = project.time_aware === undefined ? true : numberValue(project.time_aware) === 1
    const readProjectInstructions = numberValue(project.read_project_instructions) === 1
    const position = numberValue(project.position)
    const existing = await store.getProject(id)
    if (existing) {
      // The rule every row here follows: a newer local edit is never replaced by an older copy.
      if (existing.updatedAt >= updatedAt) {
        skipped.push(`project ${id} was newer here`)
        continue
      }
      // The unique index is on the folded name, so adopting a name another project holds would make
      // one file abort the whole restore. The name is the only thing kept back; the brief still lands.
      const taken = await store.findProjectByName(name)
      const nextName = taken && taken.id !== id ? existing.name : name
      if (taken && taken.id !== id) skipped.push(`project ${id} kept its name because "${name}" is taken`)
      await store.importUpdate('chat_projects', id, {
        name: nextName,
        description: textValue(project.description, 2000),
        icon,
        instructions,
        note_scope: JSON.stringify(noteScope),
        exclude_scope: JSON.stringify(excludeScope),
        note_ids: JSON.stringify(noteIds),
        tools: JSON.stringify(tools),
        tools_limited: toolsLimited ? 1 : 0,
        tool_overrides: JSON.stringify(toolOverrides),
        skill_ids: JSON.stringify(skillIds),
        group_name: textValue(project.group_name, 60),
        settings_json: typeof project.settings_json === 'string' ? project.settings_json : '{}',
        knowledge_base_ids: typeof project.knowledge_base_ids === 'string' ? project.knowledge_base_ids : '[]',
        focus_sync: focusSync ? 1 : 0,
        time_aware: timeAware ? 1 : 0,
        read_project_instructions: readProjectInstructions ? 1 : 0,
        position,
        updated_at: updatedAt,
      })
    } else {
      let importName = name
      if (await store.findProjectByName(importName)) {
        importName = await uniqueProjectName(store, importName)
        skipped.push(`project ${id} arrived as "${importName}" because "${name}" is taken`)
      }
      await store.importRow('chat_projects', {
        id,
        name: importName,
        description: textValue(project.description, 2000),
        icon,
        instructions,
        note_scope: JSON.stringify(noteScope),
        exclude_scope: JSON.stringify(excludeScope),
        note_ids: JSON.stringify(noteIds),
        tools: JSON.stringify(tools),
        tools_limited: toolsLimited ? 1 : 0,
        tool_overrides: JSON.stringify(toolOverrides),
        skill_ids: JSON.stringify(skillIds),
        group_name: textValue(project.group_name, 60),
        settings_json: typeof project.settings_json === 'string' ? project.settings_json : '{}',
        knowledge_base_ids: typeof project.knowledge_base_ids === 'string' ? project.knowledge_base_ids : '[]',
        focus_sync: focusSync ? 1 : 0,
        time_aware: timeAware ? 1 : 0,
        read_project_instructions: readProjectInstructions ? 1 : 0,
        position,
        created_at: numberValue(project.created_at, Date.now()),
        updated_at: updatedAt,
      })
    }
    summary.projects++
  }

  const knownProjects = new Set((await store.listProjects()).map((project) => project.id))

  // Threads whose local copy was newer than the file: their own row is left alone, and so is the fork
  // parent, because both are edits the reader made after this backup was written.
  const keptNewer = new Set<string>()
  const conversationEntries = rows(data.conversations)
  // Which of these threads are already here and when the local copy was last edited, asked once for the
  // whole file instead of once per row: the per-row round trips are what makes a big restore run out of
  // CPU half way through, and half a restored account is the state the caller above has to report.
  const localThreads = await store.storedUpdatedAts(
    'chat_conversations',
    conversationEntries.map((entry) => idValue(entry.id)).filter((id): id is string => id !== null),
  )
  const threadInserts: Record<string, unknown>[] = []
  const threadUpdates: { id: string, row: Record<string, unknown> }[] = []
  for (const conversation of conversationEntries) {
    const id = idValue(conversation.id)
    if (!id) continue
    const updatedAt = numberValue(conversation.updated_at, Date.now())
    const projectId = idValue(conversation.project_id)
    const row = {
      id,
      title: textValue(conversation.title, 200),
      // A summary is fed to the model but never shown, so an imported one is dropped and recomputed
      // from the messages the reader can actually see.
      summary: null,
      summary_upto: null,
      pinned: numberValue(conversation.pinned),
      starred: numberValue(conversation.starred),
      // Named explicitly even though the column has a default: `importRow` binds every column in its own
      // list, and a name it is not given becomes NULL — which a NOT NULL column turns into a dropped row.
      archived: numberValue(conversation.archived),
      // A folder belongs to the notebook, not to the backup: an id the reader does not have any more
      // is dropped rather than left dangling, so the restored row shows up as unfiled.
      folder_id: typeof conversation.folder_id === 'string' && await store.knownFolder(conversation.folder_id)
        ? conversation.folder_id
        : null,
      // The project the thread answers under, when the file carried the project itself.
      project_id: projectId && knownProjects.has(projectId) ? projectId : null,
      fork_source_message_id: idValue(conversation.fork_source_message_id),
      fork_target_message_id: idValue(conversation.fork_target_message_id),
      // The note the thread was started from. Kept as it is rather than checked against the vault: the
      // note is the reader's own and the backup does not carry notes, so a missing one is a chip with
      // nothing to open — not a reason to make every restored thread forget its origin.
      note_id: typeof conversation.note_id === 'string' && conversation.note_id !== '' ? conversation.note_id : null,
      // A conversation's overrides are the reader's own choices, so they travel — read through the same
      // normalizer the route uses, because a backup is an untrusted file like any other.
      settings: JSON.stringify(normalizeConversationSettings(conversation.settings)),
      origin: typeof conversation.origin === 'string' && (CONVERSATION_ORIGINS as readonly string[]).includes(conversation.origin)
        ? conversation.origin
        : 'chat',
      created_at: numberValue(conversation.created_at, Date.now()),
      updated_at: updatedAt,
    }
    const localAt = localThreads.get(id) ?? null
    if (localAt !== null && localAt >= updatedAt) {
      skipped.push(`conversation ${id} was newer here`)
      keptNewer.add(id)
      continue
    }
    if (localAt !== null) threadUpdates.push({ id, row })
    else threadInserts.push(row)
  }
  // Counted from what the batches wrote, so a restore that stopped between two of them reports the rows
  // that are really in the account rather than the rows the file asked for.
  await store.importRows('chat_conversations', threadInserts, (landed) => { summary.conversations += landed })
  await store.importUpdates('chat_conversations', threadUpdates, (landed) => { summary.conversations += landed })

  // Every conversation that exists here, read as ids rather than through a list page: a library larger
  // than one page would otherwise restore its newest threads whole and drop the rest silently.
  const conversations = new Set(await store.conversationIds())
  // The parent of a fork is only kept when both ends are here. Applied after the loop because a file
  // may list a fork before the thread it was forked from.
  const forkParents: { id: string, row: Record<string, unknown> }[] = []
  for (const conversation of conversationEntries) {
    const id = idValue(conversation.id)
    const parentId = idValue(conversation.parent_id)
    if (!id || !parentId || keptNewer.has(id) || !conversations.has(id) || !conversations.has(parentId)) continue
    forkParents.push({ id, row: { parent_id: parentId } })
  }
  await store.importUpdates('chat_conversations', forkParents)

  // The drafts those threads were keeping. Restored after the conversations, so a draft whose thread did
  // not come back is dropped rather than left orphaned — the panel reads them by conversation id.
  const draftRows: Record<string, unknown>[] = []
  for (const artifact of rows(data.artifacts)) {
    const id = idValue(artifact.id)
    const conversationId = idValue(artifact.conversation_id)
    if (!id || !conversationId || !conversations.has(conversationId)) continue
    // Every column is named because they are all NOT NULL, and `importRow` binds a column it is not given
    // as NULL — which `INSERT OR IGNORE` turns into a silently dropped row. `note_id` is the one exception:
    // it is the seam a later build fills, and null is what a draft that is only a draft carries.
    draftRows.push({
      id,
      conversation_id: conversationId,
      title: textValue(artifact.title, MAX_ARTIFACT_TITLE_CHARS),
      content: textValue(artifact.content, MAX_ARTIFACT_CONTENT_CHARS),
      // The link to the note this draft became. Carrying the draft without it would restore a second copy
      // of a document the reader already has, so it travels — and a link to a note the backup did not
      // carry is left as it is rather than silently re-pointed at nothing.
      note_id: typeof artifact.note_id === 'string' && artifact.note_id !== '' ? artifact.note_id : null,
      // A restored draft whose head number fell back to 1 would point at the wrong snapshot as soon as
      // its history came back with it, so the head number travels with the row.
      version: Math.max(1, numberValue(artifact.version, 1)),
      created_at: numberValue(artifact.created_at, Date.now()),
      updated_at: numberValue(artifact.updated_at, Date.now()),
    })
  }
  await store.importRows('chat_artifacts', draftRows, (landed) => { summary.artifacts += landed })
  // The snapshots come after the drafts they belong to. A version whose draft did not land is skipped
  // rather than left as a row nothing can reach.
  const restoredArtifactIds = new Set(draftRows.map((row) => String(row.id)))
  const artifactVersionRows: Record<string, unknown>[] = []
  for (const version of rows(data.artifact_versions)) {
    const id = idValue(version.id)
    const artifactId = idValue(version.artifact_id)
    const conversationId = idValue(version.conversation_id)
    const versionNumber = numberValue(version.version, 0)
    if (!id || !artifactId || !conversationId || !restoredArtifactIds.has(artifactId) || versionNumber < 1) continue
    const source = version.source === 'user' || version.source === 'assistant' || version.source === 'restore'
      ? version.source
      : 'import'
    artifactVersionRows.push({
      id,
      artifact_id: artifactId,
      conversation_id: conversationId,
      version: versionNumber,
      title: textValue(version.title, MAX_ARTIFACT_TITLE_CHARS),
      content: textValue(version.content, MAX_ARTIFACT_CONTENT_CHARS),
      source,
      message_id: idValue(version.message_id),
      created_at: numberValue(version.created_at, Date.now()),
    })
  }
  await store.importRows('chat_artifact_versions', artifactVersionRows, (landed) => { summary.artifactVersions += landed })
  // Tags are the notebook's objects, so the file's own list of them is checked against this account once
  // rather than once per link.
  const tagLinks = rows(data.conversation_tags)
    .map((link) => ({ conversationId: idValue(link.conversation_id), tagId: idValue(link.tag_id) }))
    .filter((link): link is { conversationId: string, tagId: string } =>
      Boolean(link.conversationId) && Boolean(link.tagId))
  // The account's own tags, read once: whether a link can be restored at all never depends on the link.
  const knownTagIds = new Set((await store.conversationTags()).map((tag) => tag.id))
  const linkRows: Record<string, unknown>[] = []
  for (const link of tagLinks) {
    if (!conversations.has(link.conversationId)) continue
    // A link to a tag the reader deleted is not restored.
    if (!knownTagIds.has(link.tagId)) continue
    linkRows.push({ conversation_id: link.conversationId, tag_id: link.tagId, created_at: Date.now() })
  }
  await store.importRows('chat_conversation_tags', linkRows)

  // Turns whose thread is here, read against the rows already in the account in one pass rather than one
  // query per message: this is the largest table in a backup by a wide margin.
  let droppedAttachmentRefs = 0
  const messageEntries = rows(data.messages)
  const heldMessages = await store.hasRows('chat_messages', messageEntries.map((entry) => idValue(entry.id)).filter((id): id is string => id !== null))
  const messageRows: Record<string, unknown>[] = []
  for (const message of messageEntries) {
    const id = idValue(message.id)
    const conversationId = idValue(message.conversation_id)
    if (!id || !conversationId || !conversations.has(conversationId)) continue
    if (heldMessages.has(id)) continue
    const role = message.role === 'assistant' ? 'assistant' : 'user'
    // The verdict and its reason share the `feedback` column, so a restored row keeps both: decode re-reads
    // either encoding, and re-encode writes the canonical form, which is also what bounds a hostile file's
    // reason and drops a value that names no verdict at all.
    const storedFeedback = decodeFeedback(message.feedback)
    const attachments = decodeStringList(message.attachments)
    droppedAttachmentRefs += attachments.length - attachments.filter((id) => availableAttachments.has(id)).length
    const row = {
      id,
      conversation_id: conversationId,
      role,
      content: textValue(message.content, 200_000),
      tools: typeof message.tools === 'string' ? message.tools : '[]',
      // Same reason as every other field here: a column this rebuild does not name is written as NULL,
      // and a NOT NULL column makes INSERT OR IGNORE drop the whole message.
      attachments: JSON.stringify(attachments.filter((id) => availableAttachments.has(id))),
      // Named for the same reason, and bounded by the same cap the live turn writes under: a file is not
      // allowed to put more in a row than a model is.
      reasoning: typeof message.reasoning === 'string' ? clipReasoning(message.reasoning) : '',
      status: ['complete', 'error', 'cancelled'].includes(String(message.status)) ? message.status : 'complete',
      error: typeof message.error === 'string' ? message.error.slice(0, 1000) : null,
      // A restored message is data, never live owner input: the retry path refuses to re-send one.
      source: 'import',
      input_tokens: numberValue(message.input_tokens),
      output_tokens: numberValue(message.output_tokens),
      duration_ms: numberValue(message.duration_ms),
      model_label: textValue(message.model_label, 200),
      // The pages a searched answer read and the verdict the reader left on it are both shown by the
      // transcript, so a restored row without them is a different row from the one that was saved.
      sources: typeof message.sources === 'string' ? message.sources.slice(0, 64 * 1024) : '[]',
      feedback: encodeFeedback(storedFeedback?.verdict ?? null, storedFeedback?.reason),
      // The scope a turn was asked under, kept for the same reason: a restored transcript that lost it
      // would show an answer with no explanation for why it only knew one note.
      scopes: typeof message.scopes === 'string' ? message.scopes.slice(0, 8 * 1024) : '[]',
      // The follow-up chips the answer volunteered, kept because the transcript renders them off the row: a
      // restored answer that lost them shows fewer questions than the reader saw before. Named for the
      // harder reason than `scopes`: the column is NOT NULL, so a key the restore leaves out is bound NULL
      // and `INSERT OR IGNORE` drops the whole message — the loud half of the failure this table has hit
      // twice for a column that was exported but not rebuilt here.
      suggestions: typeof message.suggestions === 'string' ? message.suggestions.slice(0, 8 * 1024) : '[]',
      // The reader's own keep, with the moment they made it. Named because a column the restore leaves out
      // is written as NULL rather than skipped: the row still lands — the column is nullable — and the
      // answer comes back off the shelf the reader put it on, which is the loss nobody would see.
      saved_at: numberOrNull(message.saved_at),
      created_at: numberValue(message.created_at, Date.now()),
    }
    messageRows.push(row)
  }
  await store.importRows('chat_messages', messageRows, (landed) => { summary.messages += landed })
  // The answers a reader paged away from. They ride with the thread they belong to: a restored
  // conversation whose pager had counted three answers but listed none would lie in its own interface.
  const versionEntries = rows(data.answer_versions)
  const heldVersions = await store.hasRows('chat_answer_versions', versionEntries.map((entry) => idValue(entry.id)).filter((id): id is string => id !== null))
  const versionRows: Record<string, unknown>[] = []
  for (const version of versionEntries) {
    const id = idValue(version.id)
    const messageId = idValue(version.message_id)
    const conversationId = idValue(version.conversation_id)
    if (!id || !messageId || !conversationId || !conversations.has(conversationId)) continue
    if (heldVersions.has(id)) continue
    const attachments = decodeStringList(version.attachments)
    droppedAttachmentRefs += attachments.length - attachments.filter((attachmentId) => availableAttachments.has(attachmentId)).length
    const row = {
      id,
      message_id: messageId,
      conversation_id: conversationId,
      content: textValue(version.content, 200_000),
      reasoning: typeof version.reasoning === 'string' ? clipReasoning(version.reasoning) : '',
      tools: typeof version.tools === 'string' ? version.tools : '[]',
      sources: typeof version.sources === 'string' ? version.sources : '[]',
      attachments: JSON.stringify(attachments.filter((id) => availableAttachments.has(id))),
      suggestions: typeof version.suggestions === 'string' ? version.suggestions : '[]',
      model_label: textValue(version.model_label, 200),
      input_tokens: numberValue(version.input_tokens),
      output_tokens: numberValue(version.output_tokens),
      duration_ms: numberValue(version.duration_ms),
      created_at: numberValue(version.created_at, Date.now()),
    }
    versionRows.push(row)
  }
  await store.importRows('chat_answer_versions', versionRows, (landed) => { summary.answerVersions += landed })
  if (droppedAttachmentRefs > 0) skipped.push(`${droppedAttachmentRefs} attachment reference(s) had no restorable file and were dropped`)
  const memoryEntries = rows(data.memories)
  const localMemoryAt = await store.storedUpdatedAts(
    'chat_memories',
    memoryEntries.map((entry) => idValue(entry.id)).filter((id): id is string => id !== null),
  )
  const memoryInserts: Record<string, unknown>[] = []
  const memoryUpdates: { id: string, row: Record<string, unknown> }[] = []
  for (const memory of memoryEntries) {
    const id = idValue(memory.id)
    if (!id) continue
    const updatedAt = numberValue(memory.updated_at, Date.now())
    const projectId = idValue(memory.project_id)
    const existingAt = localMemoryAt.get(id) ?? null
    // Never overwrite a newer local edit with an older backup copy.
    if (existingAt !== null && existingAt >= updatedAt) {
      skipped.push(`memory ${id} was newer here`)
      continue
    }
    const row = {
      id,
      content: textValue(memory.content, 2000) || 'Untitled memory',
      category: oneOf(memory.category, ASSISTANT_MEMORY_CATEGORIES, 'other'),
      source: 'import',
      status: oneOf(memory.status, ['active', 'historical', 'uncertain'], 'active'),
      // A link to a memory that is not here would be a dangling pointer, so it is dropped.
      superseded_by: null,
      valid_from: dateValue(memory.valid_from),
      valid_until: dateValue(memory.valid_until),
      // Same rule as a task's project: a fact filed under a project that did not come with the backup
      // would be a fact no turn can ever recall — worse than an unfiled one, which every turn recalls.
      project_id: projectId && knownProjects.has(projectId) ? projectId : null,
      // The note a fact was written out as is a pointer the memory page shows, so it travels with the
      // fact; a note the backup did not carry is a notebook object, not an assistant one.
      note_id: idValue(memory.note_id),
      created_at: numberValue(memory.created_at, updatedAt),
      updated_at: updatedAt,
    }
    if (existingAt !== null) memoryUpdates.push({ id, row })
    else memoryInserts.push(row)
  }
  await store.importRows('chat_memories', memoryInserts, (landed) => { summary.memories += landed })
  await store.importUpdates('chat_memories', memoryUpdates, (landed) => { summary.memories += landed })
  await importTodoBackup(store, data, summary, skipped, knownProjects)

  await importNotificationAutomationBackup(store, data, summary, skipped)

  const importedSettings = data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)
    ? data.settings as Record<string, unknown>
    : {}
  const allowed: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(importedSettings)) {
    if ((PRESERVED_IMPORT_SETTINGS as readonly string[]).includes(key)) {
      skipped.push(`kept your ${key}`)
      continue
    }
    allowed[key] = value
  }
  // Last, so a file that stopped on its rows never leaves the reader on a language or a switch they did
  // not agree to take.
  if (Object.keys(allowed).length) {
    await store.saveSettings(mergeImportedSettings(await store.getSettings(), allowed))
  }
}
