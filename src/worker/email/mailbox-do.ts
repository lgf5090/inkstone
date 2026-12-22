import { DurableObject } from 'cloudflare:workers'
import type { Env } from '../env'
import { applyMailboxMigrations, type SqlExec } from './mailbox-schema'
import {
  MailboxStore,
  type EmailData,
  type EmailRestoreData,
  type BlockedSenderRestoreData,
  type FilterRestoreData,
  type FolderPatch,
  type FolderRestoreData,
  type InboundRuleInput,
  type InboundRulePlan,
  type ListOptions,
  type MessageTagRestoreData,
  type SavedSearchRestoreData,
  type SearchOptions,
  type TagPatch,
  type TagRestoreData,
  type TemplateRestoreData,
} from './mailbox-store'
import type { EmailBatchAction, EmailBatchOrganizeAction } from '@shared/email/model'
import type { EmailSavedSearchInput, EmailSavedSearchPatch } from '@shared/email/searches'
import type { EmailFilterInput, EmailFilterPatch } from '@shared/email/rules'
import type { EmailTemplateInput, EmailTemplatePatch } from '@shared/email/templates'

export class EmailMailbox extends DurableObject<Env> {
  private readonly store: MailboxStore

  constructor(state: DurableObjectState, env: Env) {
    super(state, env)
    const sql = state.storage.sql as unknown as SqlExec
    applyMailboxMigrations(sql, state.storage)
    this.store = new MailboxStore(sql, state.storage)
  }

  getFolders() { return this.store.getFolders() }
  createFolder(name: string, parentId: string | null = null, color: string | null = null) {
    return this.store.createFolder(name, parentId, color)
  }
  updateFolder(id: string, patch: FolderPatch) { return this.store.updateFolder(id, patch) }
  deleteFolder(id: string, deleteEmails = false) { return this.store.deleteFolder(id, deleteEmails) }
  listTags() { return this.store.listTags() }
  listMessageTags() { return this.store.listMessageTags() }
  getTag(id: string) { return this.store.getTag(id) }
  findTagByPath(name: string) { return this.store.findTagByPath(name) }
  createTag(name: string, color: string | null = null) { return this.store.createTag(name, color) }
  updateTag(id: string, patch: TagPatch) { return this.store.updateTag(id, patch) }
  deleteTag(id: string) { return this.store.deleteTag(id) }
  attachTag(messageId: string, tagId: string) { return this.store.attachTag(messageId, tagId) }
  detachTag(messageId: string, tagId: string) { return this.store.detachTag(messageId, tagId) }
  attachTagPaths(messageId: string, paths: readonly string[]) { return this.store.attachTagPaths(messageId, paths) }
  listFilters() { return this.store.listFilters() }
  getFilter(id: string) { return this.store.getFilter(id) }
  createFilter(input: EmailFilterInput) { return this.store.createFilter(input) }
  updateFilter(id: string, patch: EmailFilterPatch) { return this.store.updateFilter(id, patch) }
  deleteFilter(id: string) { return this.store.deleteFilter(id) }
  listTemplates() { return this.store.listTemplates() }
  countTemplates() { return this.store.countTemplates() }
  getTemplate(id: string) { return this.store.getTemplate(id) }
  createTemplate(input: EmailTemplateInput) { return this.store.createTemplate(input) }
  updateTemplate(id: string, patch: EmailTemplatePatch) { return this.store.updateTemplate(id, patch) }
  deleteTemplate(id: string) { return this.store.deleteTemplate(id) }
  listSavedSearches() { return this.store.listSavedSearches() }
  countSavedSearches() { return this.store.countSavedSearches() }
  getSavedSearch(id: string) { return this.store.getSavedSearch(id) }
  createSavedSearch(input: EmailSavedSearchInput) { return this.store.createSavedSearch(input) }
  updateSavedSearch(id: string, patch: EmailSavedSearchPatch) { return this.store.updateSavedSearch(id, patch) }
  deleteSavedSearch(id: string) { return this.store.deleteSavedSearch(id) }
  listBlockedSenders() { return this.store.listBlockedSenders() }
  getBlockedSender(address: string) { return this.store.getBlockedSender(address) }
  addBlockedSender(address: string) { return this.store.addBlockedSender(address) }
  removeBlockedSender(address: string) { return this.store.removeBlockedSender(address) }
  isBlockedSender(address: string) { return this.store.isBlockedSender(address) }
  evaluateInboundRules(input: InboundRuleInput): InboundRulePlan { return this.store.evaluateInboundRules(input) }
  mailboxStats(now?: number) { return this.store.mailboxStats(now) }
  listAllEmails() { return this.store.listAllEmails() }
  listAllEmailsPage(afterId?: string, limit?: number) { return this.store.listAllEmailsPage(afterId, limit) }
  importFolder(folder: FolderRestoreData) { return this.store.importFolder(folder) }
  importEmail(email: EmailRestoreData) { return this.store.importEmail(email) }
  importTag(tag: TagRestoreData) { return this.store.importTag(tag) }
  importMessageTag(link: MessageTagRestoreData) { return this.store.importMessageTag(link) }
  importFilter(filter: FilterRestoreData) { return this.store.importFilter(filter) }
  importBlockedSender(blocked: BlockedSenderRestoreData) { return this.store.importBlockedSender(blocked) }
  importTemplate(template: TemplateRestoreData) { return this.store.importTemplate(template) }
  importSavedSearch(search: SavedSearchRestoreData) { return this.store.importSavedSearch(search) }
  getEmails(options: ListOptions = {}) { return this.store.getEmails(options) }
  countEmails(options: ListOptions = {}) { return this.store.countEmails(options) }
  getThreadedEmails(options: ListOptions = {}) { return this.store.getThreadedEmails(options) }
  countThreadedEmails(folder: string) { return this.store.countThreadedEmails(folder) }
  findMatchingListIds(options: ListOptions, grouped: boolean, limit: number) {
    return this.store.findMatchingListIds(options, grouped, limit)
  }
  findMatchingSearchIds(options: SearchOptions, limit: number) {
    return this.store.findMatchingSearchIds(options, limit)
  }
  getEmail(id: string, options: { includeDeleted?: boolean } = {}) { return this.store.getEmail(id, options) }
  getThreadEmails(threadId: string, limit?: number, options: { includeDeleted?: boolean } = {}) {
    return this.store.getThreadEmails(threadId, limit, options)
  }
  hasThread(threadId: string) { return this.store.hasThread(threadId) }
  hasSenderHistory(address: string) { return this.store.hasSenderHistory(address) }
  updateEmail(id: string, patch: { read?: boolean; starred?: boolean; important?: boolean; muted?: boolean; focused?: boolean }) {
    return this.store.updateEmail(id, patch)
  }
  isThreadMuted(threadId: string) { return this.store.isThreadMuted(threadId) }
  muteThread(threadId: string, muted: boolean) { return this.store.muteThread(threadId, muted) }
  setFollowUp(id: string, at: number | null) { return this.store.setFollowUp(id, at) }
  wakeFollowUps(now?: number, limit?: number) { return this.store.wakeFollowUps(now, limit) }
  snoozeEmail(id: string, until: number) { return this.store.snoozeEmail(id, until) }
  clearSnooze(id: string) { return this.store.clearSnooze(id) }
  wakeSnoozed(now?: number, limit?: number) { return this.store.wakeSnoozed(now, limit) }
  markThreadRead(threadId: string) { return this.store.markThreadRead(threadId) }
  trashEmail(id: string) { return this.store.trashEmail(id) }
  restoreEmail(id: string) { return this.store.restoreEmail(id) }
  listTrash(options: { page?: number; limit?: number } = {}) { return this.store.listTrash(options) }
  countTrash() { return this.store.countTrash() }
  emptyTrash() { return this.store.emptyTrash() }
  purgeExpiredTrash(cutoff: number) { return this.store.purgeExpiredTrash(cutoff) }
  deleteEmail(id: string) { return this.store.deleteEmail(id) }
  moveEmail(id: string, folderId: string) { return this.store.moveEmail(id, folderId) }
  batchUpdate(ids: string[], action: EmailBatchAction, folderId?: string) {
    return this.store.batchUpdate(ids, action, folderId)
  }
  batchOrganize(ids: string[], action: EmailBatchOrganizeAction, params: { tagId?: string; until?: number } = {}) {
    return this.store.batchOrganize(ids, action, params)
  }
  undoBatch(tokens: readonly string[]) { return this.store.undoBatch(tokens) }
  searchEmails(options: SearchOptions) { return this.store.searchEmails(options) }
  countSearchResults(options: SearchOptions) { return this.store.countSearchResults(options) }
  findThreadBySubject(subject: string, sender?: string) { return this.store.findThreadBySubject(subject, sender) }
  findThreadIdByMessageId(messageId: string) { return this.store.findThreadIdByMessageId(messageId) }
  checkSendRateLimit(now?: number) { return this.store.checkSendRateLimit(now) }
  createEmail(folder: string, email: EmailData) { return this.store.createEmail(folder, email) }
  saveDraft(draftId: string | null, email: EmailData) { return this.store.saveDraft(draftId, email) }
  saveDraftChecked(draftId: string | null, email: EmailData, expectedUpdatedAt?: number | null) {
    return this.store.saveDraftChecked(draftId, email, expectedUpdatedAt)
  }
  sendDraft(draftId: string, fields: Parameters<MailboxStore['sendDraft']>[1]) { return this.store.sendDraft(draftId, fields) }
  setHasAttachment(id: string, value: boolean) { return this.store.setHasAttachment(id, value) }
  updateDelivery(id: string, status: string, error: string | null, providerMessageId: string | null = null) {
    return this.store.updateDelivery(id, status, error, providerMessageId)
  }
  deliveryEvents(id: string) { return this.store.deliveryEvents(id) }
  deliveryMetrics() { return this.store.deliveryMetrics() }
  claimDeliveryRetry(id: string) { return this.store.claimDeliveryRetry(id) }
  claimInbound(messageKey: string, now?: number) { return this.store.claimInbound(messageKey, now) }
  completeInbound(messageKey: string) { return this.store.completeInbound(messageKey) }
  releaseInbound(messageKey: string) { return this.store.releaseInbound(messageKey) }
  claimOperation(operationId: string, requestHash: string, messageId: string) {
    return this.store.claimOperation(operationId, requestHash, messageId)
  }
  deliveryOperationId(messageId: string) { return this.store.deliveryOperationId(messageId) }
  deleteAll() { return this.store.deleteAll() }
}
