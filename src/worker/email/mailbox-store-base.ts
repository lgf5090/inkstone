
import type { EmailBatchAction, EmailBatchOrganizeAction, EmailBatchOrganizeResult, EmailBatchResult, EmailMatchResult, EmailUndoResult } from '@shared/email/model'
import { type EmailFolderLike } from '@shared/email/folders'
import { type EmailFilterInput, type EmailFilterPatch } from '@shared/email/rules'
import { type EmailSavedSearchInput, type EmailSavedSearchPatch } from '@shared/email/searches'
import { type EmailTemplateInput, type EmailTemplatePatch } from '@shared/email/templates'
import type { SqlExec } from './mailbox-schema'
import type { BlockedSenderRestoreData, BlockedSenderRow, DraftSaveOutcome, EmailData, EmailFilterRecord, EmailFilterRow, EmailRestoreData, EmailRow, EmailSavedSearchRow, EmailTemplateRow, FilterRestoreData, FolderPatch, FolderRestoreData, FolderRow, InboundRuleInput, InboundRulePlan, ListOptions, MailboxStats, MessageTagRestoreData, OperationClaim, SavedSearchRestoreData, SearchOptions, TagPatch, TagRestoreData, TagRow, TemplateRestoreData } from './mailbox-store-types'
export abstract class MailboxStoreBase {

  constructor(
    protected readonly sql: SqlExec,
    protected readonly storage?: { transactionSync<T>(closure: () => T): T },
  ) {}
  abstract rows<T>(query: string, ...bindings: unknown[]): T[];
  abstract one<T>(query: string, ...bindings: unknown[]): T | null;
  abstract getFolders(): FolderRow[];
  abstract folderRows(): FolderRow[];
  abstract folderRefs(): EmailFolderLike[];
  abstract createFolder(name: string, parentId?: string | null, color?: string | null): FolderRow | null;
  abstract updateFolder(id: string, patch: FolderPatch): FolderRow | null;
  abstract deleteFolder(id: string, deleteEmails?: boolean): { deletedMessageIds: string[] } | null;
  abstract listAllEmails(): EmailRow[];
  abstract listAllEmailsPage(afterId?: string, limit?: number): EmailRow[];
  abstract importFolder(folder: FolderRestoreData): boolean;
  abstract importEmail(email: EmailRestoreData): boolean;
  abstract importTag(tag: TagRestoreData): boolean;
  abstract importMessageTag(link: MessageTagRestoreData): boolean;
  abstract importFilter(filter: FilterRestoreData): boolean;
  abstract importBlockedSender(blocked: BlockedSenderRestoreData): boolean;
  abstract importTemplate(template: TemplateRestoreData): boolean;
  abstract importSavedSearch(search: SavedSearchRestoreData): boolean;
  abstract getEmails(options?: ListOptions): EmailRow[];
  abstract countEmails(options?: ListOptions): number;
  abstract getThreadedEmails(options?: ListOptions): Record<string, unknown>[];
  abstract countThreadedEmails(folder: string): number;
  abstract findMatchingListIds(options: ListOptions, grouped: boolean, limit: number): EmailMatchResult;
  abstract findMatchingSearchIds(options: SearchOptions, limit: number): EmailMatchResult;
  abstract getEmail(id: string, options?: { includeDeleted?: boolean }): EmailRow | null;
  abstract getThreadEmails(threadId: string, limit?: number, options?: { includeDeleted?: boolean }): EmailRow[];
  abstract hasThread(threadId: string): boolean;
  abstract hasSenderHistory(address: string): boolean;
  abstract updateEmail(id: string, patch: { read?: boolean; starred?: boolean; important?: boolean; muted?: boolean; focused?: boolean }): EmailRow | null;
  abstract isThreadMuted(threadId: string): boolean;
  abstract muteThread(threadId: string, muted: boolean): number;
  abstract setFollowUp(id: string, at: number | null): EmailRow | null;
  abstract wakeFollowUps(now?: number, limit?: number): string[];
  abstract snoozeEmail(id: string, until: number): EmailRow | null;
  abstract clearSnooze(id: string): EmailRow | null;
  abstract wakeSnoozed(now?: number, limit?: number): string[];
  abstract markThreadRead(threadId: string): void;
  abstract trashEmail(id: string): string | null;
  abstract restoreEmail(id: string): boolean;
  abstract listTrash(options?: { page?: number; limit?: number }): EmailRow[];
  abstract countTrash(): number;
  abstract emptyTrash(): string[];
  abstract purgeExpiredTrash(cutoff: number): string[];
  abstract deleteEmail(id: string): boolean;
  abstract moveEmail(id: string, folderId: string): boolean;
  abstract batchUpdate(ids: string[], action: EmailBatchAction, folderId?: string): EmailBatchResult;
  abstract batchOrganize(ids: string[], action: EmailBatchOrganizeAction, params?: { tagId?: string; until?: number }): EmailBatchOrganizeResult;
  abstract undoBatch(tokens: readonly string[]): EmailUndoResult;
  abstract listTags(): TagRow[];
  abstract listMessageTags(): MessageTagRestoreData[];
  abstract getTag(id: string): TagRow | null;
  abstract findTagByPath(name: string): TagRow | null;
  abstract createTag(name: string, color?: string | null): TagRow | null;
  abstract updateTag(id: string, patch: TagPatch): TagRow | null;
  abstract deleteTag(id: string): boolean;
  abstract attachTag(messageId: string, tagId: string): boolean;
  abstract detachTag(messageId: string, tagId: string): boolean;
  abstract filterRecord(row: EmailFilterRow): EmailFilterRecord | null;
  abstract listFilters(): EmailFilterRecord[];
  abstract getFilter(id: string): EmailFilterRecord | null;
  abstract createFilter(input: EmailFilterInput): EmailFilterRecord | null;
  abstract updateFilter(id: string, patch: EmailFilterPatch): EmailFilterRecord | null;
  abstract deleteFilter(id: string): boolean;
  abstract listTemplates(): EmailTemplateRow[];
  abstract countTemplates(): number;
  abstract getTemplate(id: string): EmailTemplateRow | null;
  abstract createTemplate(input: EmailTemplateInput): EmailTemplateRow | null;
  abstract updateTemplate(id: string, patch: EmailTemplatePatch): EmailTemplateRow | null;
  abstract deleteTemplate(id: string): boolean;
  abstract listSavedSearches(): EmailSavedSearchRow[];
  abstract countSavedSearches(): number;
  abstract getSavedSearch(id: string): EmailSavedSearchRow | null;
  abstract createSavedSearch(input: EmailSavedSearchInput): EmailSavedSearchRow | null;
  abstract updateSavedSearch(id: string, patch: EmailSavedSearchPatch): EmailSavedSearchRow | null;
  abstract deleteSavedSearch(id: string): boolean;
  abstract listBlockedSenders(): BlockedSenderRow[];
  abstract getBlockedSender(address: string): BlockedSenderRow | null;
  abstract addBlockedSender(address: string): BlockedSenderRow | null;
  abstract removeBlockedSender(address: string): boolean;
  abstract isBlockedSender(address: string): boolean;
  abstract evaluateInboundRules(input: InboundRuleInput): InboundRulePlan;
  abstract attachTagPaths(messageId: string, paths: readonly string[]): string[];
  abstract searchEmails(options: SearchOptions): EmailRow[];
  abstract countSearchResults(options: SearchOptions): number;
  abstract buildSearch(options: SearchOptions): { where: string; bindings: unknown[] };
  abstract findThreadIdByMessageId(messageId: string): string | null;
  abstract findThreadBySubject(subject: string, sender?: string): string | null;
  abstract checkSendRateLimit(now?: number): string | null;
  abstract createEmail(folder: string, email: EmailData): boolean;
  abstract saveDraft(draftId: string | null, email: EmailData): string | null;
  abstract saveDraftChecked(draftId: string | null, email: EmailData, expectedUpdatedAt?: number | null): DraftSaveOutcome;
  abstract sendDraft(draftId: string, fields: {
    body: string
    bodySource: string | null
    messageId: string
    date: number
    sender: string
    recipient: string
    cc: string | null
    bcc: string | null
    inReplyTo: string | null
    threadId: string | null
    emailReferences: string | null
    rawHeaders: string | null
    subject: string
  }): boolean;
  abstract setHasAttachment(id: string, value: boolean): void;
  abstract updateDelivery(id: string, status: string, error: string | null, providerMessageId?: string | null): void;
  abstract claimDeliveryRetry(id: string): boolean;
  abstract claimInbound(messageKey: string, now?: number): boolean;
  abstract completeInbound(messageKey: string): void;
  abstract releaseInbound(messageKey: string): void;
  abstract claimOperation(operationId: string, requestHash: string, messageId: string): OperationClaim;
  abstract deliveryOperationId(messageId: string): string | null;
  abstract mailboxStats(now?: number): MailboxStats;
  abstract dailyCounts(condition: string, start: number, end: number, now: number): { date: string; count: number }[];
  abstract deleteAll(): void;
}
