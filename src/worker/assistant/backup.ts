/**
 * Assistant backup: one JSON file out, merged back in.
 *
 * A backup is untrusted input the moment it comes off a disk, so the import rules are the reference
 * project's and they are load-bearing: nothing is deleted, records are matched by id so importing twice
 * is harmless, a newer local edit is never overwritten by an older copy, and a stored automation
 * arrives paused. What that project could not do — because it had one owner and one key — is leave the
 * provider configuration out; this app serves several accounts from one database, so a key from another
 * deployment has no business being installed here.
 */
import type { AssistantImportSummary, AssistantSettings } from '@shared/assistant'
import { ApiError } from '../lib/errors'
import { AssistantStore } from './store'
import { base64FromBytes, readChatObject } from './chat-files'
import { mergeBackup } from './assistant-backup-import'
import { numberValue, rows } from './assistant-backup-support'
export const ASSISTANT_BACKUP_FORMAT = 'inkstone-assistant-backup'

export const ASSISTANT_BACKUP_VERSION = 1

export interface AssistantBackup {
  format: typeof ASSISTANT_BACKUP_FORMAT
  version: number
  exportedAt: number
  data: {
    settings: AssistantSettings
    chat_attachments?: Record<string, unknown>[]
    attachment_data?: Record<string, string>
    attachment_missing?: string[]
  } & Record<string, unknown>
}

export type ImportSummary = AssistantImportSummary

export async function exportAssistant(store: AssistantStore): Promise<AssistantBackup> {
  const tables = await store.exportTables()
  const attachmentData: Record<string, string> = {}
  const attachmentMissing: string[] = []
  for (const row of rows(tables.chat_attachments)) {
    const id = typeof row.id === 'string' ? row.id : ''
    const key = typeof row.key === 'string' ? row.key : ''
    delete row.key
    if (!id || !key) continue
    const bytes = await readChatObject(store.env, key)
    if (!bytes) {
      attachmentMissing.push(id)
      continue
    }
    attachmentData[id] = base64FromBytes(bytes)
  }
  return {
    format: ASSISTANT_BACKUP_FORMAT,
    version: ASSISTANT_BACKUP_VERSION,
    exportedAt: Date.now(),
    data: {
      settings: await store.getSettings(),
      ...tables,
      attachment_data: attachmentData,
      attachment_missing: attachmentMissing,
    },
  }
}

export async function importAssistant(store: AssistantStore, raw: Record<string, unknown>): Promise<ImportSummary> {
  if (raw.format !== ASSISTANT_BACKUP_FORMAT) throw ApiError.badRequest('That is not an Inkstone assistant backup.')
  const version = numberValue(raw.version, 1)
  if (version > ASSISTANT_BACKUP_VERSION) throw ApiError.badRequest(`Unsupported assistant backup version ${version}.`)
  const data = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
    ? raw.data as Record<string, unknown>
    : {}
  const skipped: string[] = []
  const summary: ImportSummary = {
    conversations: 0,
    artifacts: 0,
    artifactVersions: 0,
    messages: 0,
    answerVersions: 0,
    attachments: 0,
    memories: 0,
    tasks: 0,
    projects: 0,
    automations: 0,
    notifications: 0,
    skipped,
  }
  try {
    await mergeBackup(store, data, summary)
  } catch (error) {
    // What D1 can promise is one transaction per batch, and a restore bigger than a batch is more than
    // one batch: a file that stops here has therefore gone in part way, and there is no rollback that can
    // un-write it. So the answer names the rows that landed and says the way on is the same file again —
    // nothing here deletes, every row is matched by id, and a newer local copy is never replaced, so a
    // second pass over the same backup continues instead of doubling anything.
    if (error instanceof ApiError) throw error
    throw new ApiError(500, 'internal', `The backup stopped part way: ${landed(summary)}. Importing the same file again continues from there.`)
  }
  return summary
}

/** The summary's counts, said the way a reader needs them after a restore that stopped. */
const LANDED_LABELS: readonly [key: keyof Omit<ImportSummary, 'skipped'>, label: string][] = [
  ['projects', 'project'], ['conversations', 'conversation'], ['messages', 'message'],
  ['answerVersions', 'answer'], ['attachments', 'attachment'], ['artifacts', 'draft'], ['artifactVersions', 'draft version'], ['memories', 'memory'],
  ['tasks', 'task'], ['automations', 'schedule'], ['notifications', 'notification'],
]

function landed(summary: ImportSummary): string {
  const parts = LANDED_LABELS
    .map(([key, label]) => [summary[key], label] as const)
    .filter(([count]) => count > 0)
    .map(([count, label]) => `${count} ${label}${count === 1 ? '' : 's'}`)
  return parts.length ? `${parts.join(' and ')} had already landed` : 'nothing had landed yet'
}
