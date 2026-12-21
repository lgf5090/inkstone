/** Tags, filters, templates, saved searches and blocked sender methods. */
import { newId } from '../lib/id'
import { EMAIL_FILTER_ACTION_TYPES, EMAIL_FILTER_MAX_RULES, parseEmailFilterActions, type EmailFilterInput, type EmailFilterPatch } from '@shared/email/rules'
import { isValidEmailTagPath, normalizeEmailTagPath } from '@shared/email/tags'
import { EMAIL_SAVED_SEARCH_MAX, normalizeEmailSavedSearchName, normalizeEmailSavedSearchQuery, type EmailSavedSearchInput, type EmailSavedSearchPatch } from '@shared/email/searches'
import { EMAIL_TEMPLATE_MAX, type EmailTemplateInput, type EmailTemplatePatch } from '@shared/email/templates'
import { emailFilterMatches, parseStoredEmailFilterConditions, resolveFilterFolder, serializeEmailFilterConditions } from './mailbox-store-helpers'
import { TAG_SELECT } from './mailbox-store-types'
import type { BlockedSenderRow, EmailFilterRecord, EmailFilterRow, EmailSavedSearchRow, EmailTemplateRow, InboundRuleInput, InboundRulePlan, MessageTagRestoreData, TagPatch, TagRow } from './mailbox-store-types'
import { MailboxStoreListing } from './mailbox-store-listing'
export abstract class MailboxStoreOrganize extends MailboxStoreListing {

  listTags(): TagRow[] {
    return this.rows<TagRow>(`${TAG_SELECT} ORDER BY t.name COLLATE NOCASE ASC, t.id ASC`)
  }

  listMessageTags(): MessageTagRestoreData[] {
    return this.rows<MessageTagRestoreData>(
      `SELECT message_id AS messageId, tag_id AS tagId, created_at AS createdAt
         FROM email_message_tags ORDER BY created_at ASC, message_id ASC, tag_id ASC`,
    )
  }

  getTag(id: string): TagRow | null {
    return this.one<TagRow>(`${TAG_SELECT} WHERE t.id = ?1`, id)
  }

  findTagByPath(name: string): TagRow | null {
    return this.one<TagRow>(`${TAG_SELECT} WHERE t.name = ?1 COLLATE NOCASE`, name)
  }

  createTag(name: string, color: string | null = null): TagRow | null {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_tags WHERE name = ?1 COLLATE NOCASE`, name)
    if (existing) return null
    const id = newId()
    this.sql.exec(
      `INSERT INTO email_tags (id, name, color, created_at) VALUES (?1, ?2, ?3, ?4)`,
      id,
      name,
      color,
      Date.now(),
    )
    return this.getTag(id)
  }

  updateTag(id: string, patch: TagPatch): TagRow | null {
    const existing = this.one<TagRow>(`SELECT id, name, color, created_at FROM email_tags WHERE id = ?1`, id)
    if (!existing) return null
    if (patch.name !== undefined) {
      const duplicate = this.one<{ id: string }>(
        `SELECT id FROM email_tags WHERE name = ?1 COLLATE NOCASE AND id != ?2`,
        patch.name,
        id,
      )
      if (duplicate) return null
    }
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      sets.push('name = ?')
      bindings.push(patch.name)
    }
    if (patch.color !== undefined) {
      sets.push('color = ?')
      bindings.push(patch.color)
    }
    if (!sets.length) return this.getTag(id)
    bindings.push(id)
    this.sql.exec(`UPDATE email_tags SET ${sets.join(', ')} WHERE id = ?`, ...bindings)
    return this.getTag(id)
  }

  deleteTag(id: string): boolean {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_tags WHERE id = ?1`, id)
    if (!existing) return false
    const run = () => {
      this.sql.exec(`DELETE FROM email_message_tags WHERE tag_id = ?1`, id)
      this.sql.exec(`DELETE FROM email_tags WHERE id = ?1`, id)
    }
    if (this.storage) this.storage.transactionSync(run)
    else run()
    return true
  }

  attachTag(messageId: string, tagId: string): boolean {
    const message = this.one<{ id: string }>(
      `SELECT id FROM email_messages WHERE id = ?1 AND deleted_at IS NULL`,
      messageId,
    )
    if (!message) return false
    const tag = this.one<{ id: string }>(`SELECT id FROM email_tags WHERE id = ?1`, tagId)
    if (!tag) return false
    this.sql.exec(
      `INSERT OR IGNORE INTO email_message_tags (message_id, tag_id, created_at) VALUES (?1, ?2, ?3)`,
      messageId,
      tagId,
      Date.now(),
    )
    return true
  }

  detachTag(messageId: string, tagId: string): boolean {
    const existing = this.one<{ message_id: string }>(
      `SELECT message_id FROM email_message_tags WHERE message_id = ?1 AND tag_id = ?2`,
      messageId,
      tagId,
    )
    if (!existing) return false
    this.sql.exec(
      `DELETE FROM email_message_tags WHERE message_id = ?1 AND tag_id = ?2`,
      messageId,
      tagId,
    )
    return true
  }

  filterRecord(row: EmailFilterRow): EmailFilterRecord | null {
    let conditionsValue: unknown
    let actionsValue: unknown
    try {
      conditionsValue = JSON.parse(row.conditions_json)
      actionsValue = JSON.parse(row.actions_json)
    } catch (error) {
      console.warn('[inkstone] email filter JSON could not be read', row.id, error)
      return null
    }
    const storedConditions = parseStoredEmailFilterConditions(conditionsValue)
    const actions = parseEmailFilterActions(actionsValue)
    if (!storedConditions || !actions) {
      console.warn('[inkstone] email filter contents are not valid', row.id)
      return null
    }
    return {
      id: row.id,
      name: row.name,
      enabled: Boolean(row.enabled),
      sortOrder: Number(row.sort_order),
      matchMode: storedConditions.matchMode,
      conditions: storedConditions.conditions,
      actions,
      stopProcessing: storedConditions.stopProcessing,
      createdAt: Number(row.created_at),
    }
  }

  listFilters(): EmailFilterRecord[] {
    const records: EmailFilterRecord[] = []
    for (const row of this.rows<EmailFilterRow>(
      `SELECT * FROM email_filters ORDER BY sort_order ASC, created_at ASC, id ASC`,
    )) {
      const record = this.filterRecord(row)
      if (record) records.push(record)
    }
    return records
  }

  getFilter(id: string): EmailFilterRecord | null {
    const row = this.one<EmailFilterRow>(`SELECT * FROM email_filters WHERE id = ?1`, id)
    return row ? this.filterRecord(row) : null
  }

  createFilter(input: EmailFilterInput): EmailFilterRecord | null {
    const count = this.one<{ total: number }>(`SELECT COUNT(*) AS total FROM email_filters`)
    if (Number(count?.total ?? 0) >= EMAIL_FILTER_MAX_RULES) return null
    const next = this.one<{ next_order: number }>(
      `SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM email_filters`,
    )
    const id = newId()
    this.sql.exec(
      `INSERT INTO email_filters (id, name, enabled, sort_order, conditions_json, actions_json, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      id,
      input.name,
      input.enabled ? 1 : 0,
      Number(next?.next_order ?? 0),
      serializeEmailFilterConditions(input.conditions, input.matchMode, input.stopProcessing),
      JSON.stringify(input.actions),
      Date.now(),
    )
    return this.getFilter(id)
  }

  updateFilter(id: string, patch: EmailFilterPatch): EmailFilterRecord | null {
    const row = this.one<EmailFilterRow>(`SELECT * FROM email_filters WHERE id = ?1`, id)
    if (!row) return null
    const changesConditions = patch.conditions !== undefined
      || patch.matchMode !== undefined
      || patch.stopProcessing !== undefined
    const existing = changesConditions ? this.filterRecord(row) : null
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      sets.push('name = ?')
      bindings.push(patch.name)
    }
    if (patch.enabled !== undefined) {
      sets.push('enabled = ?')
      bindings.push(patch.enabled ? 1 : 0)
    }
    if (changesConditions) {
      const conditions = patch.conditions ?? existing?.conditions
      if (!conditions) return null
      sets.push('conditions_json = ?')
      bindings.push(serializeEmailFilterConditions(
        conditions,
        patch.matchMode ?? existing?.matchMode,
        patch.stopProcessing ?? existing?.stopProcessing,
      ))
    }
    if (patch.actions !== undefined) {
      sets.push('actions_json = ?')
      bindings.push(JSON.stringify(patch.actions))
    }
    if (!sets.length) return this.getFilter(id)
    bindings.push(id)
    this.sql.exec(`UPDATE email_filters SET ${sets.join(', ')} WHERE id = ?`, ...bindings)
    return this.getFilter(id)
  }

  deleteFilter(id: string): boolean {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_filters WHERE id = ?1`, id)
    if (!existing) return false
    this.sql.exec(`DELETE FROM email_filters WHERE id = ?1`, id)
    return true
  }

  listTemplates(): EmailTemplateRow[] {
    return this.rows<EmailTemplateRow>(
      `SELECT id, name, subject, body, created_at, updated_at FROM email_templates
        ORDER BY name COLLATE NOCASE ASC, id ASC`,
    )
  }

  countTemplates(): number {
    const row = this.one<{ total: number }>(`SELECT COUNT(*) AS total FROM email_templates`)
    return Number(row?.total ?? 0)
  }

  getTemplate(id: string): EmailTemplateRow | null {
    return this.one<EmailTemplateRow>(
      `SELECT id, name, subject, body, created_at, updated_at FROM email_templates WHERE id = ?1`,
      id,
    )
  }

  createTemplate(input: EmailTemplateInput): EmailTemplateRow | null {
    if (this.countTemplates() >= EMAIL_TEMPLATE_MAX) return null
    if (this.one<{ id: string }>(`SELECT id FROM email_templates WHERE name = ?1 COLLATE NOCASE`, input.name)) {
      return null
    }
    const id = newId()
    const now = Date.now()
    this.sql.exec(
      `INSERT INTO email_templates (id, name, subject, body, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
      id,
      input.name,
      input.subject,
      input.body,
      now,
    )
    return this.getTemplate(id)
  }

  updateTemplate(id: string, patch: EmailTemplatePatch): EmailTemplateRow | null {
    const existing = this.one<{ id: string }>(`SELECT id FROM email_templates WHERE id = ?1`, id)
    if (!existing) return null
    if (patch.name !== undefined) {
      const duplicate = this.one<{ id: string }>(
        `SELECT id FROM email_templates WHERE name = ?1 COLLATE NOCASE AND id != ?2`,
        patch.name,
        id,
      )
      if (duplicate) return null
    }
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      sets.push('name = ?')
      bindings.push(patch.name)
    }
    if (patch.subject !== undefined) {
      sets.push('subject = ?')
      bindings.push(patch.subject)
    }
    if (patch.body !== undefined) {
      sets.push('body = ?')
      bindings.push(patch.body)
    }
    if (!sets.length) return this.getTemplate(id)
    sets.push('updated_at = ?')
    bindings.push(Date.now(), id)
    this.sql.exec(`UPDATE email_templates SET ${sets.join(', ')} WHERE id = ?`, ...bindings)
    return this.getTemplate(id)
  }

  deleteTemplate(id: string): boolean {
    if (!this.one<{ id: string }>(`SELECT id FROM email_templates WHERE id = ?1`, id)) return false
    this.sql.exec(`DELETE FROM email_templates WHERE id = ?1`, id)
    return true
  }

  listSavedSearches(): EmailSavedSearchRow[] {
    return this.rows<EmailSavedSearchRow>(
      `SELECT id, name, query, created_at FROM email_saved_searches
        ORDER BY created_at ASC, id ASC`,
    )
  }

  countSavedSearches(): number {
    const row = this.one<{ total: number }>(`SELECT COUNT(*) AS total FROM email_saved_searches`)
    return Number(row?.total ?? 0)
  }

  getSavedSearch(id: string): EmailSavedSearchRow | null {
    return this.one<EmailSavedSearchRow>(
      `SELECT id, name, query, created_at FROM email_saved_searches WHERE id = ?1`,
      id,
    )
  }

  createSavedSearch(input: EmailSavedSearchInput): EmailSavedSearchRow | null {
    const name = normalizeEmailSavedSearchName(input.name)
    const query = normalizeEmailSavedSearchQuery(input.query)
    if (!name || !query) return null
    if (this.countSavedSearches() >= EMAIL_SAVED_SEARCH_MAX) return null
    if (this.one<{ id: string }>(`SELECT id FROM email_saved_searches WHERE name = ?1 COLLATE NOCASE`, name)) {
      return null
    }
    const id = newId()
    this.sql.exec(
      `INSERT INTO email_saved_searches (id, name, query, created_at) VALUES (?1, ?2, ?3, ?4)`,
      id,
      name,
      query,
      Date.now(),
    )
    return this.getSavedSearch(id)
  }

  updateSavedSearch(id: string, patch: EmailSavedSearchPatch): EmailSavedSearchRow | null {
    if (!this.one<{ id: string }>(`SELECT id FROM email_saved_searches WHERE id = ?1`, id)) return null
    const sets: string[] = []
    const bindings: unknown[] = []
    if (patch.name !== undefined) {
      const name = normalizeEmailSavedSearchName(patch.name)
      if (!name) return null
      const duplicate = this.one<{ id: string }>(
        `SELECT id FROM email_saved_searches WHERE name = ?1 COLLATE NOCASE AND id != ?2`,
        name,
        id,
      )
      if (duplicate) return null
      sets.push('name = ?')
      bindings.push(name)
    }
    if (patch.query !== undefined) {
      const query = normalizeEmailSavedSearchQuery(patch.query)
      if (!query) return null
      sets.push('query = ?')
      bindings.push(query)
    }
    if (!sets.length) return this.getSavedSearch(id)
    bindings.push(id)
    this.sql.exec(`UPDATE email_saved_searches SET ${sets.join(', ')} WHERE id = ?`, ...bindings)
    return this.getSavedSearch(id)
  }

  deleteSavedSearch(id: string): boolean {
    if (!this.one<{ id: string }>(`SELECT id FROM email_saved_searches WHERE id = ?1`, id)) return false
    this.sql.exec(`DELETE FROM email_saved_searches WHERE id = ?1`, id)
    return true
  }

  listBlockedSenders(): BlockedSenderRow[] {
    return this.rows<BlockedSenderRow>(
      `SELECT email_normalized, created_at FROM email_blocked_senders
        ORDER BY created_at DESC, email_normalized ASC`,
    )
  }

  getBlockedSender(address: string): BlockedSenderRow | null {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return null
    return this.one<BlockedSenderRow>(
      `SELECT email_normalized, created_at FROM email_blocked_senders WHERE email_normalized = ?1`,
      normalized,
    )
  }

  addBlockedSender(address: string): BlockedSenderRow | null {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return null
    this.sql.exec(
      `INSERT OR IGNORE INTO email_blocked_senders (email_normalized, created_at) VALUES (?1, ?2)`,
      normalized,
      Date.now(),
    )
    return this.getBlockedSender(normalized)
  }

  removeBlockedSender(address: string): boolean {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return false
    if (!this.getBlockedSender(normalized)) return false
    this.sql.exec(`DELETE FROM email_blocked_senders WHERE email_normalized = ?1`, normalized)
    return true
  }

  isBlockedSender(address: string): boolean {
    const normalized = address.trim().toLowerCase()
    if (!normalized) return false
    return Boolean(this.one<{ email_normalized: string }>(
      `SELECT email_normalized FROM email_blocked_senders WHERE email_normalized = ?1`,
      normalized,
    ))
  }

  evaluateInboundRules(input: InboundRuleInput): InboundRulePlan {
    if (input.senderAddress && this.isBlockedSender(input.senderAddress)) {
      return { blocked: true, folderId: 'spam', read: true, starred: false, trash: false, tagPaths: [] }
    }
    const folders = this.folderRows()
    let folderId = 'inbox'
    let read = false
    let starred = false
    let trash = false
    const tagPaths: string[] = []
    for (const filter of this.listFilters()) {
      if (!filter.enabled || !emailFilterMatches(filter.conditions, filter.matchMode ?? 'all', input)) continue
      for (const type of EMAIL_FILTER_ACTION_TYPES) {
        for (const action of filter.actions) {
          if (action.type !== type) continue
          if (action.type === 'moveTo') {
            const target = resolveFilterFolder(folders, action.folder)
            if (!target) {
              console.warn('[inkstone] email filter move target was not found', filter.id, action.folder)
              continue
            }
            folderId = target.id
            if (target.id === 'trash') trash = true
          } else if (action.type === 'addTag') {
            if (!tagPaths.some((path) => path.toLowerCase() === action.tag.toLowerCase())) {
              tagPaths.push(action.tag)
            }
          } else if (action.type === 'markRead') {
            read = true
          } else if (action.type === 'star') {
            starred = true
          } else if (action.type === 'trash') {
            trash = true
          }
        }
      }
      if (filter.stopProcessing) break
    }
    return { blocked: false, folderId, read, starred, trash, tagPaths }
  }

  attachTagPaths(messageId: string, paths: readonly string[]): string[] {
    const applied: string[] = []
    for (const path of paths) {
      const normalized = normalizeEmailTagPath(path)
      if (!isValidEmailTagPath(normalized)) {
        console.warn('[inkstone] email filter tag path is not valid', path)
        continue
      }
      let tag = this.findTagByPath(normalized)
      if (!tag) tag = this.createTag(normalized, null)
      if (!tag) tag = this.findTagByPath(normalized)
      if (!tag) {
        console.warn('[inkstone] email filter tag could not be created', normalized)
        continue
      }
      if (!this.attachTag(messageId, tag.id)) {
        console.warn('[inkstone] email filter tag could not be attached', messageId, normalized)
        continue
      }
      applied.push(tag.name)
    }
    return applied
  }
}
