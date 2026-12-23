import { create } from 'zustand'
import type {
  KeyIV,
  PasswordVaultState,
  PasswordGroup,
  PasswordAccount,
  PasswordSettings,
  DecryptedAccount,
} from '@shared/tools/password/types'
import { sealedAad } from '@shared/tools/password/aad'
import { passwordApi } from './api'
import {
  createVaultSalt,
  decryptValue,
  deriveVaultKey,
  encryptValue,
  getKeyIv,
  hashMasterPassword,
  SEALED_PREFIX_V3,
} from './crypto'
import { reencryptAccounts } from './utils/reencrypt'
import { clearClipboardSecret } from './utils/clipboard'
import { t } from '../../../lib/i18n'

/** One tab locking must lock the others: a second tab left open kept the plaintext on screen. */
const LOCK_CHANNEL_NAME = 'inkstone-password-lock'

/** Rows fetched for the first paint; the rest arrives in the background. */
const ACCOUNT_PAGE_SIZE = 100

/**
 * Rows decrypted between yields. Small enough that one chunk stays a short task: at ~2-3 ms per row
 * a 250-row chunk blocked the main thread for most of a second, which the reader felt as a frozen
 * list while a whole-vault search or the health view was loading.
 */
const DECRYPT_CHUNK = 30

/**
 * Rows decrypted between store updates. Publishing after every chunk re-rendered the whole list 300+
 * times for a 10,000-row vault, which cost far more than the decryption itself; a few visible
 * increments are enough for the reader to see progress.
 */
const DECRYPT_PUBLISH = 1000

/**
 * The tree labels each group with the server's total, which a paged list cannot recount from the
 * rows it holds; a save, a delete or a move adjusts that total in place instead of refetching.
 */
function adjustGroupCount(
  groups: PasswordGroup[],
  groupId: string,
  delta: number,
): PasswordGroup[] {
  return groups.map((group) =>
    group.id === groupId && typeof group.accountCount === 'number'
      ? { ...group, accountCount: Math.max(0, group.accountCount + delta) }
      : group,
  )
}

/**
 * Yields a macrotask without a timer. `setTimeout(0)` is clamped to one second in a background tab,
 * which stretched the whole-vault decrypt of a 10,000-row vault from a few seconds into minutes.
 */
function yieldToEventLoop(): Promise<void> {
  if (typeof MessageChannel === 'undefined') {
    return new Promise((resolve) => setTimeout(resolve, 0))
  }
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(0)
  })
}

let lockChannel: BroadcastChannel | null = null

/**
 * A whole-vault load is in flight for one key epoch. Concurrent callers await the same promise, so
 * export, health, batch copy, and backup all observe the finished, fully decrypted vault instead of
 * returning early while chunks are still being published.
 */
let ensureAllInFlight: { keyEpoch: number; promise: Promise<void> } | null = null

function lockedState(state: PasswordVaultStore): Partial<PasswordVaultStore> {
  return {
    keyEpoch: state.keyEpoch + 1,
    isUnlocked: false,
    keyIV: null,
    selectedAccountId: null,
    // The plaintext and the metadata both go: group names and per-group counts are not secrets the
    // locked pane should keep showing. Unlock repopulates them from the server.
    groups: [],
    groupTree: [],
    accounts: [],
    selectedGroupId: null,
    decryptedAccounts: {},
    nextAccountsCursor: null,
    accountsLoaded: false,
    isLoadingMoreAccounts: false,
    accountsLoading: false,
    accountsError: false,
  }
}

/**
 * The channel is opened on first unlock, so every tab that could receive a lock is already
 * listening. Environments without `BroadcastChannel` (older browsers, jsdom) just skip the sync.
 */
function lockChannelRef(): BroadcastChannel | null {
  if (lockChannel) return lockChannel
  if (typeof BroadcastChannel === 'undefined') return null

  lockChannel = new BroadcastChannel(LOCK_CHANNEL_NAME)
  lockChannel.onmessage = (event: MessageEvent) => {
    if (event.data !== 'lock') return
    clearClipboardSecret()
    usePasswordVaultStore.setState((state) => lockedState(state))
  }
  return lockChannel
}

export type PasswordViewMode =
  | 'all'
  | 'favorites'
  | 'generator'
  | 'groups'
  | 'backup_settings'
  | 'batch_operations'
  | 'health'

export interface UpdateAccountOptions {
  /** Skip the optimistic version check after the reader chose to keep their own copy. */
  force?: boolean
}

export interface PasswordVaultStore {
  vaultState: PasswordVaultState | null
  vaultStateLoading: boolean
  vaultStateError: boolean
  /** Server-side preferences; `autoLockMinutes` is what the auto-lock timer actually uses. */
  settings: PasswordSettings | null
  isUnlocked: boolean
  keyIV: KeyIV | null
  groups: PasswordGroup[]
  groupTree: PasswordGroup[]
  accounts: PasswordAccount[]
  decryptedAccounts: Record<string, DecryptedAccount>
  selectedAccountId: string | null
  selectedGroupId: string | null
  activeView: PasswordViewMode
  /** Cursor for the next list page; null when every row the server has is loaded. */
  nextAccountsCursor: string | null
  /**
   * True once the first page (and therefore the account list) has been applied for the current key.
   * Whole-vault callers must check this before trusting `nextAccountsCursor === null`.
   */
  accountsLoaded: boolean
  isLoadingMoreAccounts: boolean
  accountsLoading: boolean
  accountsError: boolean
  /**
   * Bumped by every unlock, lock and wipe. Async work captures it before awaiting and refuses to
   * write back when it moved, so a stale response cannot repopulate a locked vault or overwrite a
   * vault that is now open under a different key.
   */
  keyEpoch: number

  // Modals
  isSettingOpen: boolean
  isResetOpen: boolean
  isRecoverOpen: boolean
  isGeneratorModalOpen: boolean
  isBatchOperationsOpen: boolean
  isExportModalOpen: boolean
  isImportModalOpen: boolean
  isBackupSettingsOpen: boolean
  targetGroupForExportImport: PasswordGroup | null

  // Methods
  checkVaultAndAutoUnlock: () => Promise<void>
  unlock: (keyiv: KeyIV) => void
  loadSettings: () => Promise<void>
  upgradeLegacyVault: (password: string) => Promise<void>
  lock: () => void
  clearVaultState: () => void
  forgetSession: () => void
  refreshData: () => Promise<void>
  loadMoreAccounts: () => Promise<void>
  ensureAllAccounts: () => Promise<void>
  setSelectedAccountId: (id: string | null) => void
  setSelectedGroupId: (id: string | null) => void
  setActiveView: (view: PasswordViewMode) => void

  // CRUD
  createAccount: (data: Partial<DecryptedAccount> & { groupId: string }) => Promise<PasswordAccount>
  updateAccount: (
    id: string,
    data: Partial<DecryptedAccount>,
    options?: UpdateAccountOptions,
  ) => Promise<PasswordAccount>
  reloadAccount: (id: string) => Promise<DecryptedAccount | null>
  deleteAccount: (id: string) => Promise<void>
  toggleFavorite: (id: string) => Promise<void>

  createGroup: (name: string, parentId?: string) => Promise<PasswordGroup>
  updateGroup: (
    id: string,
    dataOrName: string | { name?: string; parentId?: string; icon?: string; sort?: number },
  ) => Promise<void>
  deleteGroup: (id: string) => Promise<void>
  moveAccountToGroup: (accountId: string, targetGroupId: string) => Promise<void>
  reorderAccounts: (accounts: Array<{ id: string; sort: number }>) => Promise<void>

  // Modals management
  openSetting: () => void
  closeSetting: () => void
  openReset: () => void
  closeReset: () => void
  openRecover: () => void
  closeRecover: () => void
  openGeneratorModal: () => void
  closeGeneratorModal: () => void
  openBatchOperations: () => void
  closeBatchOperations: () => void
  openExportModal: (group?: PasswordGroup) => void
  closeExportModal: () => void
  openImportModal: (group?: PasswordGroup) => void
  closeImportModal: () => void
  openBackupSettings: () => void
  closeBackupSettings: () => void
}

function buildTree(groups: PasswordGroup[]): PasswordGroup[] {
  const groupMap = new Map<string, PasswordGroup>()
  const rootGroups: PasswordGroup[] = []

  const sorted = groups.toSorted((a, b) =>
    a.sort !== b.sort ? a.sort - b.sort : a.name.localeCompare(b.name, 'zh-Hans-CN', { sensitivity: 'accent' })
  )

  for (const g of sorted) {
    groupMap.set(g.id, { ...g, childs: [] })
  }

  for (const g of sorted) {
    const node = groupMap.get(g.id)!
    if (g.parentId && groupMap.has(g.parentId)) {
      groupMap.get(g.parentId)!.childs!.push(node)
    } else {
      rootGroups.push(node)
    }
  }

  return rootGroups
}


function decryptAccount(acc: PasswordAccount, keyiv: KeyIV): DecryptedAccount {
  let decryptUnreadable = false
  let legacyFormat = false
  const tryDecrypt = (field: string, val: string) => {
    if (!val) return ''
    if (!val.startsWith(SEALED_PREFIX_V3)) legacyFormat = true
    try {
      return decryptValue(keyiv, val, sealedAad(acc.id, field))
    } catch {
      decryptUnreadable = true
      return ''
    }
  }

  // A TOTP secret is the one field whose failure must be visible: showing the ciphertext as if it
  // were the secret makes the live code silently wrong, and a reset that dropped it leaves nothing
  // to notice. An unreadable non-empty value is reported so the UI can ask for the secret again.
  let totpUnreadable = false
  const sealedTotp = acc.totpSecret ?? ''
  let totpSecret = ''
  if (sealedTotp) {
    if (!sealedTotp.startsWith(SEALED_PREFIX_V3)) legacyFormat = true
    try {
      totpSecret = decryptValue(keyiv, sealedTotp, sealedAad(acc.id, 'totpSecret'))
    } catch {
      totpUnreadable = true
    }
  }

  return {
    id: acc.id,
    groupId: acc.groupId,
    title: tryDecrypt('title', acc.title),
    username: tryDecrypt('username', acc.username),
    password: tryDecrypt('password', acc.password),
    link: tryDecrypt('link', acc.link),
    remark: tryDecrypt('remark', acc.remark),
    totpSecret,
    totpUnreadable,
    decryptUnreadable,
    legacyFormat,
    isFavorite: acc.isFavorite,
    sort: acc.sort,
    createdAt: acc.createdAt,
    updatedAt: acc.updatedAt,
  }
}

export const usePasswordVaultStore = create<PasswordVaultStore>((set, get) => ({
  vaultState: null,
  vaultStateLoading: false,
  vaultStateError: false,
  settings: null,
  isUnlocked: false,
  keyIV: null,
  groups: [],
  groupTree: [],
  accounts: [],
  decryptedAccounts: {},
  selectedAccountId: null,
  selectedGroupId: null,
  activeView: 'all',
  nextAccountsCursor: null,
  accountsLoaded: false,
  isLoadingMoreAccounts: false,
  accountsLoading: false,
  accountsError: false,
  keyEpoch: 0,

  isSettingOpen: false,
  isResetOpen: false,
  isRecoverOpen: false,
  isGeneratorModalOpen: false,
  isBatchOperationsOpen: false,
  isExportModalOpen: false,
  isImportModalOpen: false,
  isBackupSettingsOpen: false,
  targetGroupForExportImport: null,

  checkVaultAndAutoUnlock: async () => {
    set({ vaultStateLoading: true, vaultStateError: false })
    try {
      const state = await passwordApi.getVaultState()
      set({ vaultState: state, vaultStateLoading: false })

      if (!state.hasVault) {
        set({ isSettingOpen: true, isUnlocked: false })
      }
    } catch (error) {
      // `vaultState` stays null, so the pane shows the retryable error branch instead of guessing
      // whether the vault exists. Log the failure so it is not silent in the console.
      console.warn('password: vault state check failed', error)
      set({ vaultStateLoading: false, vaultStateError: true })
    }
  },

  unlock: (keyiv: KeyIV) => {
    // Open the lock channel now rather than on the first local lock: a tab that never locked still
    // has to hear the tab next to it lock.
    lockChannelRef()
    set((state) => ({
      keyEpoch: state.keyEpoch + 1,
      isUnlocked: true,
      keyIV: keyiv,
      // Whoever holds the key has a vault: the locked pane asks `vaultState.hasVault` to choose between the
      // door and the setup form, and the answer read before the vault was created would lock a reader out of
      // an empty screen until the next reload.
      vaultState: state.vaultState ? { ...state.vaultState, hasVault: true } : state.vaultState,
    }))

    void get().refreshData()
    void get().loadSettings()
  },

  loadSettings: async () => {
    if (!get().keyIV) return
    try {
      set({ settings: await passwordApi.getSettings() })
    } catch (error) {
      // Keep the last known value; the 5-minute default covers a first read that failed.
      console.warn('password: settings load failed', error)
    }
  },

  upgradeLegacyVault: async (password) => {
    // Vaults created before the salted derivation are re-sealed here, while the password is in
    // hand: one atomic reset that swaps the key, the verifier and every row together.
    const legacy = getKeyIv(password)
    const salt = createVaultSalt()
    const next = deriveVaultKey(password, salt)
    const raw = await passwordApi.getAllAccounts()
    const { rows, failedIndex } = reencryptAccounts(raw, legacy, next)
    if (failedIndex >= 0) {
      throw new Error(t('tools.password.upgrade.blocked', { index: String(failedIndex + 1) }))
    }

    await passwordApi.resetMasterPassword({
      oldPassword: password,
      newMasterHash: hashMasterPassword(password),
      newKdfSalt: salt,
      accounts: rows,
    })
    get().unlock(next)
  },

  lock: () => {
    set(lockedState)
    clearClipboardSecret()
    // Tell the other tabs. `postMessage` does not deliver to the sender, so this tab does not
    // re-enter the handler.
    lockChannelRef()?.postMessage('lock')
  },

  clearVaultState: () => {
    set((state) => ({
      keyEpoch: state.keyEpoch + 1,
      vaultState: { hasVault: false },
      isUnlocked: false,
      keyIV: null,
      groups: [],
      groupTree: [],
      accounts: [],
      decryptedAccounts: {},
      selectedAccountId: null,
      selectedGroupId: null,
      nextAccountsCursor: null,
      accountsLoaded: false,
      accountsLoading: false,
      accountsError: false,
    }))
  },

  forgetSession: () => {
    // Signing out must leave nothing of the previous reader behind: not the plaintext, not the
    // ciphertext, and not the answer "this account has a vault". `vaultState: null` makes the pane
    // ask the server again for whoever signs in next.
    set((state) => ({
      keyEpoch: state.keyEpoch + 1,
      vaultState: null,
      vaultStateLoading: false,
      vaultStateError: false,
      isUnlocked: false,
      keyIV: null,
      groups: [],
      groupTree: [],
      accounts: [],
      decryptedAccounts: {},
      selectedAccountId: null,
      selectedGroupId: null,
      nextAccountsCursor: null,
      accountsLoaded: false,
      accountsLoading: false,
      accountsError: false,
      isSettingOpen: false,
      isResetOpen: false,
      isRecoverOpen: false,
      isExportModalOpen: false,
      isImportModalOpen: false,
      isBackupSettingsOpen: false,
      isBatchOperationsOpen: false,
      isGeneratorModalOpen: false,
      targetGroupForExportImport: null,
    }))
  },

  refreshData: async () => {
    const { keyIV, keyEpoch } = get()
    if (!keyIV) return

    set({ accountsLoading: true, accountsError: false })
    try {
      // The first page is what the list needs to paint. Everything else (counts, search, health,
      // batch selection) asks for the rest through `ensureAllAccounts`, which keeps a 10,000-row
      // vault from paying for every row before the first card is on screen.
      const [groups, page] = await Promise.all([
        passwordApi.getGroups(),
        passwordApi.getAccountsPage({ limit: ACCOUNT_PAGE_SIZE }),
      ])

      // A lock, a re-key or a second unlock while this was in flight makes the answer stale: the
      // old key would otherwise write its plaintext back into a vault that is now locked or keyed
      // differently.
      if (get().keyEpoch !== keyEpoch) return

      const groupTree = buildTree(groups)
      const decryptedMap: Record<string, DecryptedAccount> = {}
      for (const acc of page.items) {
        decryptedMap[acc.id] = decryptAccount(acc, keyIV)
      }

      set({
        groups,
        groupTree,
        accounts: page.items,
        decryptedAccounts: decryptedMap,
        nextAccountsCursor: page.nextCursor,
        accountsLoaded: true,
        accountsError: false,
        selectedGroupId: get().selectedGroupId || (groups[0]?.id ?? null),
      })

      // The rest arrives page by page as the list scrolls. Whole-vault features (search, health,
      // batch selection, export, drag reorder, a group or favourites view) ask for it explicitly
      // through `ensureAllAccounts`; unlocking a 10,000-row vault must not decrypt all of it first.
    } catch (error) {
      // The list surfaces a retry banner instead of pretending an empty vault. Keep whatever rows
      // were already loaded so a background refresh failure does not blank the screen.
      console.warn('password: refresh failed', error)
      if (get().keyEpoch === keyEpoch) set({ accountsError: true })
    } finally {
      if (get().keyEpoch === keyEpoch) set({ accountsLoading: false })
    }
  },

  loadMoreAccounts: async () => {
    const { keyIV, keyEpoch, nextAccountsCursor, isLoadingMoreAccounts } = get()
    if (!keyIV || !nextAccountsCursor || isLoadingMoreAccounts) return

    set({ isLoadingMoreAccounts: true })
    try {
      const page = await passwordApi.getAccountsPage({
        limit: ACCOUNT_PAGE_SIZE,
        cursor: nextAccountsCursor,
      })
      if (get().keyEpoch !== keyEpoch) return

      const existing = get().decryptedAccounts
      const additions: Record<string, DecryptedAccount> = {}
      for (const acc of page.items) additions[acc.id] = decryptAccount(acc, keyIV)

      // Merge by id: a row saved while the page was in flight may already be here.
      const merged = [...get().accounts]
      const known = new Set(merged.map((row) => row.id))
      for (const row of page.items) if (!known.has(row.id)) merged.push(row)

      set({
        accounts: merged,
        decryptedAccounts: { ...existing, ...additions },
        nextAccountsCursor: page.nextCursor,
      })
    } catch (error) {
      // Best effort: leave the list as it is; scrolling again retries. Log the failed page.
      console.warn('password: load more accounts failed', error)
    } finally {
      if (get().keyEpoch === keyEpoch) set({ isLoadingMoreAccounts: false })
    }
  },

  /**
   * Loads every remaining row in one request. Search, health, batch selection and drag reorder need
   * the whole vault; the list itself does not, which is why this is explicit rather than automatic.
   */
  ensureAllAccounts: async () => {
    const initial = get()
    const keyIV = initial.keyIV
    if (!keyIV) throw new Error(t('tools.password.common.vault_locked'))
    if (initial.accountsLoaded && !initial.nextAccountsCursor) return
    if (ensureAllInFlight && ensureAllInFlight.keyEpoch === initial.keyEpoch) {
      return ensureAllInFlight.promise
    }

    const keyEpoch = initial.keyEpoch
    const entry: { keyEpoch: number; promise: Promise<void> } = {
      keyEpoch,
      promise: Promise.resolve(),
    }
    entry.promise = (async () => {
      let state = get()
      if (state.keyEpoch !== keyEpoch || !state.keyIV) return

      // Opening a whole-vault view before the first page has landed must not mistake "nothing
      // loaded yet" for "empty vault".
      if (!state.accountsLoaded) {
        await get().refreshData()
        state = get()
        if (state.keyEpoch !== keyEpoch || !state.keyIV) return
        if (!state.accountsLoaded) throw new Error(t('tools.password.common.load_all_failed'))
        if (!state.nextAccountsCursor) return
      }

      const rows = await passwordApi.getAllAccounts()
      if (get().keyEpoch !== keyEpoch) return

      // The rows land at once so counts and search see the whole vault; decryption is chunked so a
      // 10,000-row vault does not lock the main thread while the reader keeps scrolling.
      set({ accounts: rows, nextAccountsCursor: null, accountsLoaded: true })
      if (rows.length === 0) {
        set({ decryptedAccounts: {} })
        return
      }
      const decryptedMap: Record<string, DecryptedAccount> = {}
      let published = 0
      for (let offset = 0; offset < rows.length; offset += DECRYPT_CHUNK) {
        for (const acc of rows.slice(offset, offset + DECRYPT_CHUNK)) {
          decryptedMap[acc.id] = decryptAccount(acc, keyIV)
        }
        if (get().keyEpoch !== keyEpoch) return
        const done = Math.min(offset + DECRYPT_CHUNK, rows.length)
        if (done >= rows.length || done - published >= DECRYPT_PUBLISH) {
          published = done
          set({ decryptedAccounts: { ...decryptedMap } })
        }
        if (done < rows.length) {
          await yieldToEventLoop()
        }
      }
    })().finally(() => {
      if (ensureAllInFlight === entry) ensureAllInFlight = null
    })
    ensureAllInFlight = entry
    return entry.promise
  },

  setSelectedAccountId: (id) => set({ selectedAccountId: id }),
  setSelectedGroupId: (id) => set({ selectedGroupId: id }),
  setActiveView: (view) => set({ activeView: view }),

  createAccount: async (data) => {
    const { keyIV, decryptedAccounts, accounts, groups } = get()
    if (!keyIV) throw new Error('Vault is locked')

    // The id is chosen before the first seal: it is the associated data, so the ciphertext can only
    // be opened for this row.
    const id = data.id ?? crypto.randomUUID()
    const encryptedPayload: Partial<PasswordAccount> & { groupId: string; id: string } = {
      id,
      groupId: data.groupId,
      title: data.title ? encryptValue(keyIV, data.title, sealedAad(id, 'title')) : '',
      username: data.username ? encryptValue(keyIV, data.username, sealedAad(id, 'username')) : '',
      password: data.password ? encryptValue(keyIV, data.password, sealedAad(id, 'password')) : '',
      link: data.link ? encryptValue(keyIV, data.link, sealedAad(id, 'link')) : '',
      remark: data.remark ? encryptValue(keyIV, data.remark, sealedAad(id, 'remark')) : '',
      totpSecret: data.totpSecret ? encryptValue(keyIV, data.totpSecret, sealedAad(id, 'totpSecret')) : '',
      isFavorite: Boolean(data.isFavorite),
      sort: data.sort ?? accounts.length,
    }

    const created = await passwordApi.createAccount(encryptedPayload)
    const dec = decryptAccount(created, keyIV)
    const nextGroups = adjustGroupCount(groups, created.groupId, 1)

    set({
      accounts: [...accounts, created],
      decryptedAccounts: { ...decryptedAccounts, [created.id]: dec },
      groups: nextGroups,
      groupTree: buildTree(nextGroups),
      selectedAccountId: created.id,
    })

    return created
  },

  updateAccount: async (id, data, options) => {
    const { keyIV, keyEpoch, accounts } = get()
    if (!keyIV) throw new Error('Vault is locked')

    const encryptedUpdates: Partial<PasswordAccount> & { expectedUpdatedAt?: number } = {}
    // The version the editor last saw: a second tab that wrote in the meantime gets a conflict
    // instead of being silently overwritten. A reader who resolved the conflict with "keep mine"
    // drops the precondition so the server takes the version on screen.
    const known = accounts.find((account) => account.id === id)
    if (known && !options?.force) encryptedUpdates.expectedUpdatedAt = known.updatedAt
    if (data.groupId !== undefined) encryptedUpdates.groupId = data.groupId
    if (data.title !== undefined) encryptedUpdates.title = encryptValue(keyIV, data.title, sealedAad(id, 'title'))
    if (data.username !== undefined) encryptedUpdates.username = encryptValue(keyIV, data.username, sealedAad(id, 'username'))
    if (data.password !== undefined) encryptedUpdates.password = encryptValue(keyIV, data.password, sealedAad(id, 'password'))
    if (data.link !== undefined) encryptedUpdates.link = encryptValue(keyIV, data.link, sealedAad(id, 'link'))
    if (data.remark !== undefined) encryptedUpdates.remark = encryptValue(keyIV, data.remark, sealedAad(id, 'remark'))
    if (data.totpSecret !== undefined) encryptedUpdates.totpSecret = encryptValue(keyIV, data.totpSecret, sealedAad(id, 'totpSecret'))
    if (data.isFavorite !== undefined) encryptedUpdates.isFavorite = data.isFavorite
    if (data.sort !== undefined) encryptedUpdates.sort = data.sort

    const updated = await passwordApi.updateAccount(id, encryptedUpdates)
    if (get().keyEpoch !== keyEpoch) {
      // Locked or re-keyed while the write was in flight: the row is on the server, but this
      // session must not decrypt it into a vault that no longer holds that key.
      return updated
    }
    const dec = decryptAccount(updated, keyIV)

    // Re-read after the await: another write (a favourite toggle, a second tab's save) may have
    // landed in between, and the snapshot taken before the request would undo it.
    const movedFrom =
      known && data.groupId !== undefined && data.groupId !== known.groupId
        ? known.groupId
        : null
    set((state) => {
      const groups = movedFrom
        ? adjustGroupCount(
            adjustGroupCount(state.groups, movedFrom, -1),
            updated.groupId,
            1,
          )
        : state.groups
      return {
        accounts: state.accounts.map((a) => (a.id === id ? updated : a)),
        decryptedAccounts: { ...state.decryptedAccounts, [id]: dec },
        ...(movedFrom ? { groups, groupTree: buildTree(groups) } : {}),
      }
    })

    return updated
  },

  reloadAccount: async (id) => {
    const { keyIV, keyEpoch } = get()
    if (!keyIV) return null
    const all = await passwordApi.getAllAccounts()
    if (get().keyEpoch !== keyEpoch) return null
    const stored = all.find((account) => account.id === id)
    if (!stored) return null
    const decrypted = decryptAccount(stored, keyIV)
    set((state) => {
      const known = state.accounts.some((account) => account.id === id)
      return {
        accounts: known
          ? state.accounts.map((account) => (account.id === id ? stored : account))
          : [...state.accounts, stored],
        decryptedAccounts: { ...state.decryptedAccounts, [id]: decrypted },
      }
    })
    return decrypted
  },

  deleteAccount: async (id) => {
    await passwordApi.deleteAccount(id)
    const { accounts, decryptedAccounts, selectedAccountId, groups } = get()

    const removed = accounts.find((account) => account.id === id)
    const nextAccounts = accounts.filter((a) => a.id !== id)
    const nextDecrypted = { ...decryptedAccounts }
    delete nextDecrypted[id]
    const nextGroups = removed ? adjustGroupCount(groups, removed.groupId, -1) : groups

    set({
      accounts: nextAccounts,
      decryptedAccounts: nextDecrypted,
      groups: nextGroups,
      groupTree: buildTree(nextGroups),
      selectedAccountId: selectedAccountId === id ? null : selectedAccountId,
    })
  },

  toggleFavorite: async (id) => {
    const { decryptedAccounts, accounts } = get()
    const target = decryptedAccounts[id]
    if (!target) return
    const next = !target.isFavorite

    // Flip locally first: two clicks in quick succession must build on each other, not on the
    // pre-request snapshot (which made the pair cancel out on the server while the UI flipped once).
    set({
      decryptedAccounts: { ...decryptedAccounts, [id]: { ...target, isFavorite: next } },
      accounts: accounts.map((a) => (a.id === id ? { ...a, isFavorite: next } : a)),
    })

    try {
      await get().updateAccount(id, { isFavorite: next })
    } catch (error) {
      const state = get()
      set({
        decryptedAccounts: {
          ...state.decryptedAccounts,
          [id]: { ...target, isFavorite: target.isFavorite },
        },
        accounts: state.accounts.map((a) =>
          a.id === id ? { ...a, isFavorite: target.isFavorite } : a,
        ),
      })
      throw error
    }
  },

  createGroup: async (name, parentId = '') => {
    const created = await passwordApi.createGroup({ name, parentId })
    const { groups } = get()
    const nextGroups = [...groups, created]
    set({
      groups: nextGroups,
      groupTree: buildTree(nextGroups),
      selectedGroupId: created.id,
    })
    return created
  },

  updateGroup: async (id, dataOrName) => {
    const patch = typeof dataOrName === 'string' ? { name: dataOrName } : dataOrName
    const updated = await passwordApi.updateGroup(id, patch)
    const { groups } = get()
    const nextGroups = groups.map((g) => (g.id === id ? updated : g))
    set({
      groups: nextGroups,
      groupTree: buildTree(nextGroups),
    })
  },

  deleteGroup: async (id) => {
    await passwordApi.deleteGroup(id)
    const { groups, selectedGroupId } = get()
    const nextGroups = groups.filter((g) => g.id !== id)
    set({
      groups: nextGroups,
      groupTree: buildTree(nextGroups),
      selectedGroupId: selectedGroupId === id ? (nextGroups[0]?.id ?? null) : selectedGroupId,
    })
  },

  moveAccountToGroup: async (accountId, targetGroupId) => {
    await get().updateAccount(accountId, { groupId: targetGroupId })
  },

  reorderAccounts: async (items) => {
    await passwordApi.reorderAccounts(items)
    const { accounts } = get()
    const sortMap = new Map(items.map((i) => [i.id, i.sort]))
    // Reorder the array as well: updating `sort` alone left the list in its old order until the next
    // full refresh, so a drag looked like it had done nothing.
    const nextAccounts = accounts
      .map((a) => (sortMap.has(a.id) ? { ...a, sort: sortMap.get(a.id)! } : a))
      .sort((a, b) => a.sort - b.sort || a.id.localeCompare(b.id))
    set({ accounts: nextAccounts })
  },

  openSetting: () => set({ isSettingOpen: true }),
  closeSetting: () => set({ isSettingOpen: false }),
  openReset: () => set({ isResetOpen: true }),
  closeReset: () => set({ isResetOpen: false }),
  openRecover: () => set({ isRecoverOpen: true }),
  closeRecover: () => set({ isRecoverOpen: false }),
  openGeneratorModal: () => set({ isGeneratorModalOpen: true }),
  closeGeneratorModal: () => set({ isGeneratorModalOpen: false }),
  openBatchOperations: () => set({ isBatchOperationsOpen: true }),
  closeBatchOperations: () => set({ isBatchOperationsOpen: false }),
  openExportModal: (group) => set({ isExportModalOpen: true, targetGroupForExportImport: group || null }),
  closeExportModal: () => set({ isExportModalOpen: false, targetGroupForExportImport: null }),
  openImportModal: (group) => set({ isImportModalOpen: true, targetGroupForExportImport: group || null }),
  closeImportModal: () => set({ isImportModalOpen: false, targetGroupForExportImport: null }),
  openBackupSettings: () => set({ isBackupSettingsOpen: true }),
  closeBackupSettings: () => set({ isBackupSettingsOpen: false }),
}))
