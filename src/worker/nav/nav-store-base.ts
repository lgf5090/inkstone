
import { type NavAiSettings, type NavBackup, type NavBackupState, type NavBootstrap, type NavCategory, type NavDisplaySettings, type NavImportCategory, type NavImportLink, type NavLink, type NavLinkHealth, type NavSearchResult, type NavSearchSettings, type NavTrashEntry, type NavVisit } from '@shared/nav/model'
import { type NavCategoryRow } from './access'
import { type NavLinkRow } from './selectors'
import type { NavCategoryInput, NavLinkInput, NavLinkPatch } from './nav-store-support'
export abstract class NavStoreBase {

  constructor(
    protected readonly db: D1Database,
    readonly userId: string,
  ) {}
  abstract categoryRows(): Promise<NavCategoryRow[]>;
  abstract categories(): Promise<NavCategory[]>;
  abstract category(id: string): Promise<NavCategoryRow | null>;
  abstract linkRows(): Promise<NavLinkRow[]>;
  abstract links(): Promise<NavLink[]>;
  abstract linkTagRows(): Promise<Array<{ link_id: string; tag: string }>>;
  abstract withTags(links: NavLink[], rows: Array<{ link_id: string; tag: string }>): NavLink[];
  abstract linkHealthRows(): Promise<Array<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>>;
  abstract withHealth(links: NavLink[], rows: Array<{ link_id: string; level: NavLinkHealth['level']; status: number | null; error_code: string | null; checked_at: number }>): NavLink[];
  abstract setLinkTags(id: string, tags: readonly string[]): Promise<void>;
  abstract visits(): Promise<Record<string, NavVisit>>;
  abstract bootstrap(unlocked: ReadonlySet<string>, offset?: number): Promise<NavBootstrap>;
  abstract search(unlocked: ReadonlySet<string>, query: string, categoryId: string | null, includeChildren: boolean, offset?: number, tag?: string | null): Promise<NavSearchResult>;
  abstract settingsGroup(key: 'display'): Promise<NavDisplaySettings>;
  abstract saveSettingsGroup(key: 'display' | 'search' | 'ai', value: unknown): Promise<void>;
  abstract settings(): Promise<{ display: NavDisplaySettings; search: NavSearchSettings; ai: NavAiSettings }>;
  abstract webdavConfig(): Promise<{ url: string; username: string }>;
  abstract saveWebdavConfig(url: string, username: string): Promise<void>;
  abstract webdavSecret(): Promise<string | null>;
  abstract saveWebdavSecret(ciphertext: string): Promise<void>;
  abstract clearWebdavSecret(): Promise<void>;
  abstract webdavSettings(): Promise<{ url: string; username: string; hasPassword: boolean }>;
  abstract backupState(): Promise<NavBackupState>;
  abstract saveBackupState(state: NavBackupState): Promise<void>;
  abstract createCategory(input: NavCategoryInput): Promise<NavCategory>;
  abstract nextCategorySort(parentId: string | null): Promise<number>;
  abstract updateCategory(id: string, patch: { name?: string; icon?: string; passwordHash?: string | null; useDefaultPassword?: boolean; sortOrder?: number }): Promise<NavCategory>;
  abstract deleteCategory(id: string, fallbackCategoryId: string): Promise<void>;
  abstract reorderCategories(parentId: string | null, orderedIds: readonly string[], hiddenCategoryIds?: ReadonlySet<string>): Promise<void>;
  abstract createLink(input: NavLinkInput): Promise<NavLink>;
  abstract linkRow(id: string): Promise<NavLinkRow | null>;
  abstract nextLinkSort(categoryId: string): Promise<number>;
  abstract updateLink(id: string, patch: NavLinkPatch): Promise<NavLink>;
  abstract deleteLink(id: string): Promise<void>;
  abstract reorderLinks(scope: 'pinned' | 'category', orderedIds: readonly string[], categoryId?: string, hiddenCategoryIds?: ReadonlySet<string>): Promise<void>;
  abstract linksByIds(ids: readonly string[]): Promise<NavLinkRow[]>;
  abstract countLinks(): Promise<number>;
  abstract ensureSemanticKeys(): Promise<void>;
  abstract existingLinkMatches(ids: readonly string[], keys: readonly string[], bySemanticKey: boolean): Promise<{ ids: Set<string>; keys: Set<string> }>;
  abstract recordVisits(batchId: string, entries: readonly { linkId: string; count: number }[], hiddenCategoryIds?: ReadonlySet<string>): Promise<void>;
  abstract deleteLinks(ids: readonly string[]): Promise<{ deleted: number; failed: string[] }>;
  abstract parseTrash(row: { link_id: string; payload: string; deleted_at: number }): NavTrashEntry | null;
  abstract trash(): Promise<NavTrashEntry[]>;
  abstract restoreTrash(id: string, fallbackCategoryId?: string): Promise<NavLink>;
  abstract purgeTrash(id: string): Promise<void>;
  abstract moveLinks(ids: readonly string[], categoryId: string): Promise<{ moved: number; failed: string[] }>;
  abstract tagLinks(ids: readonly string[], tags: readonly string[]): Promise<{ tagged: string[]; failed: string[] }>;
  abstract rewriteLinks(ids: readonly string[], template: string): Promise<{ updated: { id: string; url: string }[]; failed: { id: string; error: string }[] }>;
  abstract assertTwoLevelTree(incoming: readonly NavImportCategory[]): Promise<void>;
  abstract importData(categories: readonly NavImportCategory[], links: readonly NavImportLink[], skipExisting: boolean, checkMergedNesting?: boolean, reuseCategories?: boolean, updateKind?: boolean, excludedCategoryIds?: ReadonlySet<string>, semanticDedup?: boolean): Promise<{
    imported: number
    importedCategories: number
    skipped: number
    categoryIds: string[]
    linkIds: string[]
    categoryIdMap: Record<string, string>
    linkIdMap: Record<string, string>
  }>;
  abstract idsOwnedByAnotherUser(table: 'nav_categories' | 'nav_links', ids: readonly string[]): Promise<Set<string>>;
  abstract restore(backup: NavBackup): Promise<{ restoredLinks: number; restoredCategories: number; restoredVisits: number; unlockedCategoryNames: string[] }>;
  abstract restoreSnapshot(backup: NavBackup): Promise<{ restoredLinks: number; restoredCategories: number; restoredVisits: number; unlockedCategoryNames: string[] }>;
}
