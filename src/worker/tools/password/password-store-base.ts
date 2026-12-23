/** Password store shared state and domain method contracts. */
import type { PasswordAccount, PasswordAuditEntry, PasswordBackupRecord, PasswordGroup, PasswordSettings, PasswordVaultState } from '@shared/tools/password/types'
export abstract class PasswordStoreBase {

  constructor(
    protected readonly db: D1Database,
    protected readonly userId: string,
  ) {}
  abstract getVaultState(): Promise<PasswordVaultState>;
  abstract getVault(): Promise<{ masterHash: string; kdfSalt: string; createdAt: number; updatedAt: number } | null>;
  abstract initVault(masterHash: string, kdfSalt: string): Promise<PasswordVaultState>;
  abstract resetMasterPassword(newMasterHash: string, newKdfSalt: string, accounts: Array<{
      id: string
      title: string
      username: string
      password: string
      link?: string
      remark?: string
      totpSecret?: string
    }>): Promise<void>;
  abstract buildAccountUpdates(accounts: Array<{
      id: string
      title: string
      username: string
      password: string
      link?: string
      remark?: string
      totpSecret?: string
    }>, now: number): D1PreparedStatement[];
  abstract wipeVault(): Promise<string[]>;
  abstract getGroups(): Promise<PasswordGroup[]>;
  abstract getGroupAccountCounts(): Promise<Record<string, number>>;
  abstract getGroup(id: string): Promise<PasswordGroup | null>;
  abstract createGroup(data: { id?: string; name: string; parentId?: string; icon?: string; sort?: number }): Promise<PasswordGroup>;
  abstract updateGroup(id: string, data: { name?: string; parentId?: string; icon?: string; sort?: number }): Promise<PasswordGroup>;
  abstract deleteGroup(id: string): Promise<void>;
  abstract getAccounts(groupId?: string): Promise<PasswordAccount[]>;
  abstract getAccountsPage(options: {
    limit: number
    cursor?: string
    groupId?: string
  }): Promise<{ items: PasswordAccount[]; nextCursor: string | null }>;
  abstract getAccount(id: string): Promise<PasswordAccount | null>;
  abstract createAccount(data: {
    id?: string
    groupId: string
    title?: string
    username?: string
    password?: string
    link?: string
    remark?: string
    totpSecret?: string
    isFavorite?: boolean
    sort?: number
  }): Promise<PasswordAccount>;
  abstract updateAccount(id: string, data: {
      groupId?: string
      title?: string
      username?: string
      password?: string
      link?: string
      remark?: string
      totpSecret?: string
      isFavorite?: boolean
      sort?: number
      expectedUpdatedAt?: number
    }): Promise<PasswordAccount>;
  abstract deleteAccount(id: string): Promise<void>;
  abstract batchDeleteAccounts(accountIds: string[]): Promise<void>;
  abstract batchMoveAccounts(accountIds: string[], targetGroupId: string): Promise<void>;
  abstract reorderAccounts(accounts: Array<{ id: string; sort: number }>): Promise<void>;
  abstract batchImportAccounts(groupId: string, accounts: Array<{
      id?: string
      title?: string
      username?: string
      password?: string
      link?: string
      remark?: string
      totpSecret?: string
      sort?: number
    }>): Promise<PasswordAccount[]>;
  abstract getSettings(): Promise<PasswordSettings>;
  abstract saveSettings(data: { autoLockMinutes?: number }): Promise<PasswordSettings>;
  abstract setVerifierTarget(cost: number): Promise<void>;
  abstract retargetVerifier(password: string, targetCost: number, previousHash: string): Promise<number>;
  abstract recordVerifierSample(cost: number, measuredMs: number, force?: boolean): Promise<void>;
  abstract recordAudit(action: string, detail?: Record<string, unknown>): Promise<void>
  abstract consumeConfirmNonce(jti: string, expiresAt: number, now?: number): Promise<boolean>;
  abstract listAudit(limit?: number, offset?: number): Promise<PasswordAuditEntry[]>;
  abstract getBackups(): Promise<PasswordBackupRecord[]>;
  abstract getBackupRecord(id: string): Promise<PasswordBackupRecord | null>;
  abstract pruneBackups(): Promise<string[]>;
  abstract addBackupRecord(record: {
    id?: string
    filename: string
    r2Key: string
    size: number
    type: 'auto' | 'manual'
  }): Promise<PasswordBackupRecord>;
  abstract deleteBackupRecord(id: string): Promise<PasswordBackupRecord | null>;
  abstract getAllData(): Promise<{ groups: PasswordGroup[]; accounts: PasswordAccount[] }>;
  abstract restoreData(data: { groups: PasswordGroup[]; accounts: PasswordAccount[] }): Promise<void>;
  abstract buildReplaceStatements(data: {
    groups: PasswordGroup[]
    accounts: PasswordAccount[]
  }): D1PreparedStatement[];
  abstract buildUpsertStatements(data: {
    groups: PasswordGroup[]
    accounts: PasswordAccount[]
  }): D1PreparedStatement[];
  abstract bindGroupInsert(group: PasswordGroup, upsert?: boolean): D1PreparedStatement;
  abstract bindAccountInsert(account: PasswordAccount, upsert?: boolean): D1PreparedStatement;
  abstract deleteRowsMissingFrom(data: { groups: PasswordGroup[]; accounts: PasswordAccount[] }, snapshot: { groups: PasswordGroup[]; accounts: PasswordAccount[] }): Promise<void>;
}
