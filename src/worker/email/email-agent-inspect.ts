/** Email agent filter token parsing and mailbox inspection. */
import { type EmailFilterAction, type EmailFilterCondition } from '@shared/email/rules'
import { ApiError } from '../lib/errors'
import type { Env } from '../env'
import { listEmailAccounts } from './account-store'
import { listEmailContacts, listEmailGroups, toEmailContact } from './contacts'
import { emailMailbox } from './mailbox-stub'
import type { FolderRow } from './mailbox-store'
import { listScheduledSends } from './scheduled-send'
import { assertEmailOwner, resolveEmailAccount } from './tools'
import { accountView, filterDto, folderDto, matchFolder, readTagPath, savedSearchDto, settingsView, tagDto, templateDto } from './email-agent-views'
import type { EmailAgentSection } from './email-agent-types'
export function parseFilterTokenConditions(values: readonly string[]): EmailFilterCondition[] {
  const conditions: EmailFilterCondition[] = []
  const fields = new Set<string>()
  for (const raw of values.slice(0, 5)) {
    const token = raw.trim()
    if (!token) continue
    let condition: EmailFilterCondition | null = null
    if (/^(has[-_ ]?attachment)$/i.test(token)) condition = { field: 'hasAttachment', value: true }
    else {
      const match = /^(from|to|subject)\s*(?:contains\s*)?[:=]\s*(.+)$/i.exec(token)
      if (match) {
        const field = match[1]!.toLowerCase() === 'from'
          ? 'fromContains'
          : match[1]!.toLowerCase() === 'to' ? 'toContains' : 'subjectContains'
        condition = { field, value: match[2]!.trim() }
      } else {
        const size = /^(?:min(?:imum)?[-_ ]?bytes|larger)\s*[:=]\s*(\d+)$/i.exec(token)
        if (size) condition = { field: 'minBytes', value: Number(size[1]) }
      }
    }
    if (!condition || fields.has(condition.field)) throw ApiError.badRequest(`The rule condition "${token}" is not valid`)
    fields.add(condition.field)
    conditions.push(condition)
  }
  if (!conditions.length) throw ApiError.badRequest('At least one rule condition is required')
  return conditions
}

export function parseFilterTokenActions(values: readonly string[], folders: readonly FolderRow[]): EmailFilterAction[] {
  const actions: EmailFilterAction[] = []
  const types = new Set<string>()
  for (const raw of values.slice(0, 5)) {
    const token = raw.trim()
    if (!token) continue
    let action: EmailFilterAction | null = null
    const move = /^(?:move(?:\s+to)?|folder)\s*[:=]\s*(.+)$/i.exec(token)
    const tag = /^tag\s*[:=]\s*(.+)$/i.exec(token)
    if (move) {
      const folder = matchFolder(folders, move[1]!.trim())
      if (!folder) throw new ApiError(404, 'email_folder_not_found', `Folder "${move[1]!.trim()}" was not found`)
      action = { type: 'moveTo', folder: folder.id }
    } else if (tag) {
      const path = readTagPath(tag[1]!.trim())
      action = { type: 'addTag', tag: path }
    } else if (/^(mark\s+)?read$/i.test(token)) action = { type: 'markRead' }
    else if (/^star$/i.test(token)) action = { type: 'star' }
    else if (/^(move\s+to\s+)?trash$/i.test(token)) action = { type: 'trash' }
    if (!action || types.has(action.type)) throw ApiError.badRequest(`The rule action "${token}" is not valid`)
    types.add(action.type)
    actions.push(action)
  }
  if (!actions.length) throw ApiError.badRequest('At least one rule action is required')
  return actions
}

export async function inspectEmailAgent(
  env: Env,
  userId: string,
  input: { accountId?: string; section: EmailAgentSection },
): Promise<Record<string, unknown>> {
  await assertEmailOwner(env, userId)
  const section = input.section
  if (section === 'contacts') {
    const [contacts, groups] = await Promise.all([
      listEmailContacts(env.DB, userId, { limit: 50 }),
      listEmailGroups(env.DB, userId),
    ])
    return { contacts: contacts.map(toEmailContact), groups }
  }
  const account = await resolveEmailAccount(env, userId, input.accountId)
  const mailbox = emailMailbox(env, account.id)
  switch (section) {
    case 'folders':
      return { account: accountView(account), folders: (await mailbox.getFolders()).map(folderDto) }
    case 'tags':
      return { account: accountView(account), tags: (await mailbox.listTags()).map(tagDto) }
    case 'searches':
      return { account: accountView(account), searches: (await mailbox.listSavedSearches()).map(savedSearchDto) }
    case 'rules':
      return {
        account: accountView(account),
        filters: (await mailbox.listFilters()).map(filterDto),
        blockedSenders: (await mailbox.listBlockedSenders()).map((row) => ({
          address: row.email_normalized,
          createdAt: new Date(Number(row.created_at)).toISOString(),
        })),
      }
    case 'templates':
      return { account: accountView(account), templates: (await mailbox.listTemplates()).map(templateDto) }
    case 'settings':
      return { account: accountView(account), settings: settingsView(account) }
    case 'scheduled':
      return {
        account: accountView(account),
        scheduled: (await listScheduledSends(env, userId, account.id, 50)).map((row) => ({
          id: row.id,
          accountId: row.accountId,
          draftId: row.draftId,
          sendAt: row.sendAt,
          status: row.status,
          lastError: row.lastError,
        })),
      }
    case 'stats':
      return { account: accountView(account), stats: mailbox.mailboxStats() }
    case 'overview': {
      const [folders, tags, searches, filters, blocked, templates, stats] = await Promise.all([
        mailbox.getFolders(),
        mailbox.listTags(),
        mailbox.listSavedSearches(),
        mailbox.listFilters(),
        mailbox.listBlockedSenders(),
        mailbox.listTemplates(),
        Promise.resolve(mailbox.mailboxStats()),
      ])
      return {
        accounts: (await listEmailAccounts(env.DB, userId)).map(accountView),
        account: accountView(account),
        folders: folders.map(folderDto),
        tags: tags.map(tagDto),
        searches: searches.map(savedSearchDto),
        filters: filters.map(filterDto),
        blockedSenders: blocked.map((row) => ({ address: row.email_normalized, createdAt: new Date(Number(row.created_at)).toISOString() })),
        templates: templates.map(templateDto),
        stats,
      }
    }
    default:
      throw ApiError.badRequest('The requested mailbox section is not supported')
  }
}
