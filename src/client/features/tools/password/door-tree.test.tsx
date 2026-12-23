// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { ConfirmHost, PromptHost } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { usePasswordVaultStore } from './store'
import { passwordApi, PasswordApiError } from './api'
import {
  decryptValue,
  deriveVaultKey,
  encryptValue,
} from './crypto'
import { Door } from './Door'
import { Setting } from './Setting'
import { Reset } from './Reset'
import { Recover } from './Recover'
import { useAutoLock } from './useAutoLock'
import { GroupTree } from './GroupTree'
import { GroupTreeNode, MAX_GROUP_TREE_DEPTH } from './GroupTreeNode'
import { ToolsSidebar } from '../ToolsSidebar'
import type {
  PasswordAccount,
  PasswordGroup,
} from '@shared/tools/password/types'
import { MASTER_PASSWORD_MAX_LENGTH } from '@shared/tools/password/types'

let view: RenderedElement | null = null

function setInputValue(input: HTMLInputElement, value: string) {
  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(input, value)
  } else {
    input.value = value
  }
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function renderWithHosts(node: React.ReactNode) {
  view = renderElement(
    createElement(
      'div',
      null,
      node,
      createElement(ConfirmHost, { key: 'confirm-host' }),
      createElement(PromptHost, { key: 'prompt-host' }),
    ),
  )
  return view
}

describe('WS-5: Password Manager Core UI - Door System & Group Tree', () => {
  const masterPassword = 'MyPass' // a vault created before the length rule: still opens
  const VAULT_SALT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  const keyiv = deriveVaultKey(masterPassword, VAULT_SALT)

  beforeAll(async () => { await initI18n() })

  beforeEach(() => {
    localStorage.clear()

    // Reset store state
    usePasswordVaultStore.setState({
      vaultState: {
        hasVault: true,
      },
      isUnlocked: false,
      keyIV: null,
      groups: [],
      groupTree: [],
      accounts: [],
      decryptedAccounts: {},
      selectedAccountId: null,
      selectedGroupId: null,
      isSettingOpen: false,
      isResetOpen: false,
      isRecoverOpen: false,
    })

    vi.restoreAllMocks()
  })

  afterEach(() => {
    act(() => {
      view?.unmount()
    })
    view = null
    document.body.innerHTML = ''
    vi.useRealTimers()
  })

  // ---------------------------------------------------------------- Door
  describe('Door Component', () => {
    it('renders centered card with 6-digit password input and actions', () => {
      renderWithHosts(createElement(Door))

      const card = document.querySelector('[data-testid="password-door-card"]')
      expect(card).toBeTruthy()
      expect(card?.textContent).toContain(t('tools.password.door.title'))

      const input = document.querySelector<HTMLInputElement>('[data-testid="password-door-input"]')
      expect(input).toBeTruthy()
      expect(input?.maxLength).toBe(MASTER_PASSWORD_MAX_LENGTH)

      expect(document.querySelector('[data-testid="password-door-forgot"]')).toBeTruthy()
      expect(document.querySelector('[data-testid="password-door-modify"]')).toBeTruthy()
    })

    it('detects CapsLock real-time via event.getModifierState', () => {
      renderWithHosts(createElement(Door))
      const input = document.querySelector<HTMLInputElement>('[data-testid="password-door-input"]')!

      // CapsLock is ON
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'A',
            bubbles: true,
            modifierCapsLock: true,
          }),
        )
      })

      // Caps lock alert should appear
      const capsAlert = document.querySelector('[data-testid="password-door-caps-lock"]')
      expect(capsAlert).toBeTruthy()
      expect(capsAlert?.textContent).toContain(t('tools.password.door.caps_lock'))

      // CapsLock is OFF
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent('keyup', {
            key: 'a',
            bubbles: true,
            modifierCapsLock: false,
          }),
        )
      })

      expect(document.querySelector('[data-testid="password-door-caps-lock"]')).toBeNull()
    })

    it('intercepts Chinese IME composition state and shows warning', () => {
      renderWithHosts(createElement(Door))
      const input = document.querySelector<HTMLInputElement>('[data-testid="password-door-input"]')!

      act(() => {
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      })

      const imeAlert = document.querySelector('[data-testid="password-door-ime-warn"]')
      expect(imeAlert).toBeTruthy()
      expect(imeAlert?.textContent).toContain(t('tools.password.door.ime_warn'))

      act(() => {
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      })

      expect(document.querySelector('[data-testid="password-door-ime-warn"]')).toBeNull()
    })

    it('refuses an empty submission without asking the server', async () => {
      // There is no length floor on unlocking any more (a vault created before the rule may hold a
      // short password), but an empty box still must not spend an attempt.
      const unlockSpy = vi.spyOn(passwordApi, 'unlock')
      renderWithHosts(createElement(Door))
      const card = document.querySelector('[data-testid="password-door-card"]')!

      const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="password-door-submit"]')!
      await act(async () => {
        submitBtn.click()
      })

      expect(card.classList.contains('door-fail')).toBe(true)
      expect(unlockSpy).not.toHaveBeenCalled()
      expect(usePasswordVaultStore.getState().isUnlocked).toBe(false)
    })

    it('accepts a short legacy password and lets the server decide', async () => {
      vi.spyOn(passwordApi, 'unlock').mockResolvedValue({ ok: true, salt: VAULT_SALT })
      vi.spyOn(passwordApi, 'getGroups').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAllAccounts').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAccountsPage').mockResolvedValue({ items: [], nextCursor: null })

      renderWithHosts(createElement(Door))
      act(() => {
        setInputValue(document.querySelector<HTMLInputElement>('[data-testid="password-door-input"]')!, 'abc')
      })
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="password-door-submit"]')!.click()
      })

      expect(usePasswordVaultStore.getState().isUnlocked).toBe(true)
    })

    it('shakes and shows fail error when wrong password is submitted', async () => {
      const encAccount: PasswordAccount = {
        id: 'acc-1',
        groupId: 'grp-1',
        title: encryptValue(keyiv, 'My Vault Account'),
        username: encryptValue(keyiv, 'admin'),
        password: encryptValue(keyiv, 'secret'),
        link: '',
        remark: '',
        isFavorite: false,
        sort: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      usePasswordVaultStore.setState({ accounts: [encAccount] })
      // The wrong-password answer now comes from the server, which owns the verifier and the limit.
      vi.spyOn(passwordApi, 'unlock').mockRejectedValue(
        new PasswordApiError('Master password is incorrect', 401, 'wrong_password'),
      )

      renderWithHosts(createElement(Door))
      const input = document.querySelector<HTMLInputElement>('[data-testid="password-door-input"]')!
      const card = document.querySelector('[data-testid="password-door-card"]')!

      act(() => {
        setInputValue(input, 'Wrong1')
      })

      const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="password-door-submit"]')!
      await act(async () => {
        submitBtn.click()
      })

      expect(card.classList.contains('door-fail')).toBe(true)
      const errorEl = document.querySelector('[data-testid="password-door-error"]')
      expect(errorEl?.textContent).toContain(t('tools.password.door.fail'))
      expect(usePasswordVaultStore.getState().isUnlocked).toBe(false)
    })

    it('unlocks successfully on correct 6-digit password submitted via Enter key', async () => {
      const encAccount: PasswordAccount = {
        id: 'acc-1',
        groupId: 'grp-1',
        title: encryptValue(keyiv, 'My Vault Account'),
        username: encryptValue(keyiv, 'admin'),
        password: encryptValue(keyiv, 'secret'),
        link: '',
        remark: '',
        isFavorite: false,
        sort: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      usePasswordVaultStore.setState({ accounts: [encAccount] })
      vi.spyOn(passwordApi, 'unlock').mockResolvedValue({ ok: true, salt: VAULT_SALT })
      vi.spyOn(passwordApi, 'getGroups').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAllAccounts').mockResolvedValue([encAccount])
      vi.spyOn(passwordApi, 'getAccountsPage').mockResolvedValue({ items: [encAccount], nextCursor: null })

      renderWithHosts(createElement(Door))
      const input = document.querySelector<HTMLInputElement>('[data-testid="password-door-input"]')!

      act(() => {
        setInputValue(input, masterPassword)
      })

      await act(async () => {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })

      expect(usePasswordVaultStore.getState().isUnlocked).toBe(true)
      expect(usePasswordVaultStore.getState().keyIV?.key).toBe(keyiv.key)
    })

    it('navigates to recover and reset modals from Door links', () => {
      renderWithHosts(createElement(Door))

      const forgotBtn = document.querySelector<HTMLButtonElement>('[data-testid="password-door-forgot"]')!
      act(() => {
        forgotBtn.click()
      })
      expect(usePasswordVaultStore.getState().isRecoverOpen).toBe(true)

      const modifyBtn = document.querySelector<HTMLButtonElement>('[data-testid="password-door-modify"]')!
      act(() => {
        modifyBtn.click()
      })
      expect(usePasswordVaultStore.getState().isResetOpen).toBe(true)
    })
  })

  // ---------------------------------------------------------------- Setting
  describe('Setting Component (First-Time Vault Initialization)', () => {
    it('evaluates password strength in real time', () => {
      usePasswordVaultStore.setState({ isSettingOpen: true })
      renderWithHosts(createElement(Setting))

      const input = document.querySelector<HTMLInputElement>('[data-testid="password-setting-input"]')!

      act(() => {
        setInputValue(input, '123456')
      })

      const strengthSection = document.querySelector('[data-testid="password-setting-strength"]')
      expect(strengthSection).toBeTruthy()
      const label = document.querySelector('[data-testid="password-strength-label"]')
      expect(label?.textContent).toBeTruthy()
    })

    it('shows mismatch error if passwords do not match', async () => {
      usePasswordVaultStore.setState({ isSettingOpen: true })
      renderWithHosts(createElement(Setting))

      const input1 = document.querySelector<HTMLInputElement>('[data-testid="password-setting-input"]')!
      const input2 = document.querySelector<HTMLInputElement>('[data-testid="password-setting-confirm"]')!

      act(() => {
        setInputValue(input1, 'Pass01234')
        setInputValue(input2, 'Pass01235')
      })

      const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="password-setting-submit"]')!
      await act(async () => {
        submitBtn.click()
      })

      const error = document.querySelector('[data-testid="password-setting-error"]')
      expect(error?.textContent).toContain(t('tools.password.setting.mismatch'))
      expect(usePasswordVaultStore.getState().isUnlocked).toBe(false)
    })

    it('calls initVault, creates default group & welcome account, and auto-unlocks', async () => {
      const initSpy = vi.spyOn(passwordApi, 'initVault').mockResolvedValue({ hasVault: true })
      const createGroupSpy = vi.spyOn(passwordApi, 'createGroup').mockResolvedValue({
        id: 'group-default-1',
        name: t('tools.password.setting.default_group'),
        parentId: '',
        sort: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      const createAccountSpy = vi.spyOn(passwordApi, 'createAccount').mockResolvedValue({
        id: 'acc-welcome',
        groupId: 'group-default-1',
        title: 'cipher-title',
        username: 'cipher-user',
        password: 'cipher-pass',
        link: '',
        remark: '',
        isFavorite: false,
        sort: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      vi.spyOn(passwordApi, 'getGroups').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAllAccounts').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAccountsPage').mockResolvedValue({ items: [], nextCursor: null })

      usePasswordVaultStore.setState({ isSettingOpen: true })
      renderWithHosts(createElement(Setting))

      const input1 = document.querySelector<HTMLInputElement>('[data-testid="password-setting-input"]')!
      const input2 = document.querySelector<HTMLInputElement>('[data-testid="password-setting-confirm"]')!

      act(() => {
        setInputValue(input1, 'Init0123')
        setInputValue(input2, 'Init0123')
      })

      const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="password-setting-submit"]')!
      await act(async () => {
        submitBtn.click()
      })

      expect(initSpy).toHaveBeenCalled()
      expect(createGroupSpy).toHaveBeenCalledWith(
        expect.objectContaining({ name: t('tools.password.setting.default_group') }),
      )
      expect(createAccountSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: 'group-default-1',
        }),
      )
      // The welcome card must not carry the master password: that made every vault an offline oracle.
      const welcomePayload = createAccountSpy.mock.calls[0]![0] as { id: string; password: string }
      const initSalt = initSpy.mock.calls[0]![1] as string
      expect(
        decryptValue(
          deriveVaultKey('Init0123', initSalt),
          welcomePayload.password,
          `password:${welcomePayload.id}`,
        ),
      ).not.toBe('Init0123')
      expect(usePasswordVaultStore.getState().isSettingOpen).toBe(false)
      expect(usePasswordVaultStore.getState().isUnlocked).toBe(true)
    })

    it('finishes a half-created vault instead of dead-ending on "already initialized"', async () => {
      const salt = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
      vi.spyOn(passwordApi, 'initVault').mockRejectedValue(
        new PasswordApiError('Vault is already initialized', 400, 'vault_already_initialized'),
      )
      vi.spyOn(passwordApi, 'unlock').mockResolvedValue({ ok: true, salt })
      vi.spyOn(passwordApi, 'getGroups').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAllAccounts').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAccountsPage').mockResolvedValue({ items: [], nextCursor: null })
      const groupSpy = vi.spyOn(passwordApi, 'createGroup').mockResolvedValue({
        id: 'group-recovered',
        name: t('tools.password.setting.default_group'),
        parentId: '',
        sort: 0,
        createdAt: 1,
        updatedAt: 1,
      })
      vi.spyOn(passwordApi, 'createAccount').mockResolvedValue({
        id: 'acc-recovered',
        groupId: 'group-recovered',
        title: '',
        username: '',
        password: '',
        link: '',
        remark: '',
        isFavorite: false,
        sort: 0,
        createdAt: 1,
        updatedAt: 1,
      })

      usePasswordVaultStore.setState({ isSettingOpen: true, isUnlocked: false })
      renderWithHosts(createElement(Setting))

      act(() => {
        setInputValue(document.querySelector<HTMLInputElement>('[data-testid="password-setting-input"]')!, 'Init0123')
        setInputValue(document.querySelector<HTMLInputElement>('[data-testid="password-setting-confirm"]')!, 'Init0123')
      })
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="password-setting-submit"]')!.click()
      })

      expect(groupSpy).toHaveBeenCalled()
      expect(usePasswordVaultStore.getState().isUnlocked).toBe(true)
      expect(usePasswordVaultStore.getState().keyIV?.key).toBe(deriveVaultKey('Init0123', salt).key)
    })

    it('keeps the door reachable for a lock taken right after setup', async () => {
      // The blank pane was real, not a harness artefact: the vault state read before the setup still said
      // "no vault", so locking took the setup branch — whose form opens only from its own modal flag — and
      // the screen rendered nothing at all until a reload.
      usePasswordVaultStore.setState({ vaultState: { hasVault: false }, isUnlocked: false, keyIV: null })
      vi.spyOn(passwordApi, 'getGroups').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAllAccounts').mockResolvedValue([])
      vi.spyOn(passwordApi, 'getAccountsPage').mockResolvedValue({ items: [], nextCursor: null })

      await act(async () => {
        usePasswordVaultStore.getState().unlock({ key: 'k', iv: 'i' })
      })
      expect(usePasswordVaultStore.getState().vaultState).toEqual({ hasVault: true })

      act(() => {
        usePasswordVaultStore.getState().lock()
      })
      const after = usePasswordVaultStore.getState()
      expect(after.isUnlocked).toBe(false)
      expect(after.vaultState?.hasVault).toBe(true)
    })
  })

  // ---------------------------------------------------------------- Reset
  describe('Reset Component (Change Master Password)', () => {
    it('validates old password and blocks reset if old password is wrong', async () => {
      usePasswordVaultStore.setState({ isResetOpen: true })
      vi.spyOn(passwordApi, 'unlock').mockRejectedValue(
        new PasswordApiError('Master password is incorrect', 401, 'wrong_password'),
      )
      renderWithHosts(createElement(Reset))

      const oldInput = document.querySelector<HTMLInputElement>('[data-testid="password-reset-old"]')!
      const newInput = document.querySelector<HTMLInputElement>('[data-testid="password-reset-new"]')!
      const confirmInput = document.querySelector<HTMLInputElement>('[data-testid="password-reset-confirm"]')!

      act(() => {
        setInputValue(oldInput, 'WrongPass1')
        setInputValue(newInput, 'NewPass26')
        setInputValue(confirmInput, 'NewPass26')
      })

      const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="password-reset-submit"]')!
      await act(async () => {
        submitBtn.click()
      })

      const error = document.querySelector('[data-testid="password-reset-error"]')
      expect(error).toBeTruthy()
      expect(error?.textContent).toContain(t('tools.password.door.fail'))
    })

    it('batch re-encrypts all accounts and calls resetMasterPassword on success', async () => {
      const existingAccount: PasswordAccount = {
        id: 'acc-existing',
        groupId: 'grp-1',
        title: encryptValue(keyiv, 'Old Plain Title'),
        username: encryptValue(keyiv, 'oldUser'),
        password: encryptValue(keyiv, 'oldPass'),
        link: encryptValue(keyiv, 'https://example.com'),
        remark: encryptValue(keyiv, 'note'),
        totpSecret: encryptValue(keyiv, 'JBSWY3DPEHPK3PXP'),
        isFavorite: false,
        sort: 1,
        createdAt: 1000,
        updatedAt: 1000,
      }

      usePasswordVaultStore.setState({
        isResetOpen: true,
        isUnlocked: true,
        accounts: [existingAccount],
      })

      const resetApiSpy = vi.spyOn(passwordApi, 'resetMasterPassword').mockResolvedValue({ ok: true })
      vi.spyOn(passwordApi, 'unlock').mockResolvedValue({ ok: true, salt: VAULT_SALT })
      vi.spyOn(passwordApi, 'getAllAccounts').mockResolvedValue([existingAccount])
      vi.spyOn(passwordApi, 'getAccountsPage').mockResolvedValue({ items: [existingAccount], nextCursor: null })

      renderWithHosts(createElement(Reset))

      const oldInput = document.querySelector<HTMLInputElement>('[data-testid="password-reset-old"]')!
      const newInput = document.querySelector<HTMLInputElement>('[data-testid="password-reset-new"]')!
      const confirmInput = document.querySelector<HTMLInputElement>('[data-testid="password-reset-confirm"]')!

      const newPass = 'FreshP99'
      act(() => {
        setInputValue(oldInput, masterPassword)
        setInputValue(newInput, newPass)
        setInputValue(confirmInput, newPass)
      })

      const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="password-reset-submit"]')!
      await act(async () => {
        submitBtn.click()
      })

      expect(resetApiSpy).toHaveBeenCalled()
      const payload = resetApiSpy.mock.calls[0][0]
      expect(payload.accounts).toHaveLength(1)

      const newKeyIv = deriveVaultKey(newPass, payload.newKdfSalt)
      const reencryptedAccount = payload.accounts[0]
      expect(reencryptedAccount.id).toBe(existingAccount.id)
      // The secret must survive the key change and still decode under the new key.
      expect(decryptValue(newKeyIv, reencryptedAccount.totpSecret, `totpSecret:${reencryptedAccount.id}`)).toBe('JBSWY3DPEHPK3PXP')
      expect(usePasswordVaultStore.getState().keyIV?.key).toBe(newKeyIv.key)
      expect(usePasswordVaultStore.getState().isResetOpen).toBe(false)
    })

    it('aborts without sending anything when a stored field cannot be opened by the old password', async () => {
      // The old implementation re-encrypted the raw ciphertext here, which lost the value for good.
      const intact: PasswordAccount = {
        id: 'acc-intact',
        groupId: 'grp-1',
        title: encryptValue(keyiv, 'Title'),
        username: encryptValue(keyiv, 'user'),
        password: encryptValue(keyiv, 'pass'),
        link: encryptValue(keyiv, 'https://example.com'),
        remark: '',
        isFavorite: false,
        sort: 1,
        createdAt: 1000,
        updatedAt: 1000,
      }
      const corrupt: PasswordAccount = { ...intact, id: 'acc-corrupt', password: 'deadbeef' }

      usePasswordVaultStore.setState({
        isResetOpen: true,
        isUnlocked: true,
        accounts: [intact, corrupt],
      })

      const resetApiSpy = vi.spyOn(passwordApi, 'resetMasterPassword').mockResolvedValue({ ok: true })
      vi.spyOn(passwordApi, 'getAllAccounts').mockResolvedValue([intact, corrupt])
      vi.spyOn(passwordApi, 'unlock').mockResolvedValue({ ok: true, salt: VAULT_SALT })

      renderWithHosts(createElement(Reset))

      act(() => {
        setInputValue(
          document.querySelector<HTMLInputElement>('[data-testid="password-reset-old"]')!,
          masterPassword,
        )
        setInputValue(
          document.querySelector<HTMLInputElement>('[data-testid="password-reset-new"]')!,
          'FreshP99',
        )
        setInputValue(
          document.querySelector<HTMLInputElement>('[data-testid="password-reset-confirm"]')!,
          'FreshP99',
        )
      })

      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="password-reset-submit"]')!.click()
      })

      expect(resetApiSpy).not.toHaveBeenCalled()
      const error = document.querySelector('[data-testid="password-reset-error"]')
      expect(error?.textContent).toContain(t('tools.password.reset.aborted', { index: '2' }))
    })
  })

  // ---------------------------------------------------------------- Recover
  describe('Recover Component', () => {
    it('explains that the master password cannot be recovered and shows no part of it', () => {
      usePasswordVaultStore.setState({
        isRecoverOpen: true,
        vaultState: { hasVault: true },
      })

      renderWithHosts(createElement(Recover))

      expect(document.querySelector('[data-testid="password-recover-body"]')?.textContent).toBe(
        t('tools.password.recover.body'),
      )
      // The old screen printed the first three characters; nothing in this DOM may repeat them.
      expect(document.body.textContent).not.toContain(masterPassword.slice(0, 3))
      expect(document.querySelector('[data-testid="password-recover-prefix-badge"]')).toBeNull()
      expect(document.querySelector('[data-testid="password-recover-suffix-input"]')).toBeNull()
    })

    it('offers the reset modal to a reader who still knows the old password', async () => {
      usePasswordVaultStore.setState({ isRecoverOpen: true, vaultState: { hasVault: true } })
      renderWithHosts(createElement(Recover))

      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="password-recover-open-reset"]')!.click()
      })

      expect(usePasswordVaultStore.getState().isRecoverOpen).toBe(false)
      expect(usePasswordVaultStore.getState().isResetOpen).toBe(true)
    })

    it('erases the unreadable vault after confirmation and returns to setup', async () => {
      usePasswordVaultStore.setState({
        isRecoverOpen: true,
        isUnlocked: false,
        vaultState: { hasVault: true },
        accounts: [],
      })
      const wipeSpy = vi.spyOn(passwordApi, 'wipeVault').mockResolvedValue({ ok: true })
      const reauthSpy = vi
        .spyOn(passwordApi, 'reauth')
        .mockResolvedValue({ token: 'confirm-token', expiresInMs: 120000 })

      renderWithHosts(createElement(Recover))

      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="password-recover-wipe"]')!.click()
      })

      // The shared confirm host renders a second dialog; the trigger button in the Recover modal
      // carries the same label, so the click has to be scoped to the dialog on top.
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
      const confirmDialog = dialogs[dialogs.length - 1]
      expect(confirmDialog).toBeTruthy()
      const destructive = Array.from(confirmDialog!.querySelectorAll<HTMLButtonElement>('button')).find(
        (btn) => btn.textContent?.trim() === t('tools.password.recover.wipe'),
      )
      expect(destructive).toBeTruthy()
      await act(async () => {
        destructive!.click()
      })

      // The confirm dialog only says what will happen; the master password mints the token.
      const reauthInput = document.querySelector<HTMLInputElement>('[data-testid="reauth-password"]')
      expect(reauthInput).not.toBeNull()
      act(() => {
        setInputValue(reauthInput!, masterPassword)
      })
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="reauth-submit"]')!.click()
      })

      expect(reauthSpy).toHaveBeenCalledWith(masterPassword, 'wipe', '')
      expect(wipeSpy).toHaveBeenCalledWith('confirm-token')
      const state = usePasswordVaultStore.getState()
      expect(state.vaultState).toEqual({ hasVault: false })
      expect(state.isSettingOpen).toBe(true)
      expect(state.isRecoverOpen).toBe(false)
    })
  })

  // ---------------------------------------------------------------- useAutoLock
  describe('useAutoLock Hook', () => {
    function AutoLockHost({ timeout }: { timeout?: number }) {
      useAutoLock(timeout)
      return createElement('div', { 'data-testid': 'autolock-host' })
    }

    it('automatically destroys memory keyIV and locks screen after 5 minutes of blur', async () => {
      vi.useFakeTimers()
      usePasswordVaultStore.setState({
        isUnlocked: true,
        keyIV: keyiv,
      })

      renderWithHosts(createElement(AutoLockHost, { timeout: 300_000 }))

      act(() => {
        window.dispatchEvent(new Event('blur'))
      })

      act(() => {
        vi.advanceTimersByTime(240_000)
      })
      expect(usePasswordVaultStore.getState().isUnlocked).toBe(true)

      await act(async () => {
        vi.advanceTimersByTime(60_000)
        await Promise.resolve()
      })

      expect(usePasswordVaultStore.getState().isUnlocked).toBe(false)
      expect(usePasswordVaultStore.getState().keyIV).toBeNull()
    })

    it('cancels auto-lock if focus returns before 5 minutes', () => {
      vi.useFakeTimers()
      usePasswordVaultStore.setState({
        isUnlocked: true,
        keyIV: keyiv,
      })

      renderWithHosts(createElement(AutoLockHost, { timeout: 300_000 }))

      act(() => {
        window.dispatchEvent(new Event('blur'))
        vi.advanceTimersByTime(120_000)
      })

      act(() => {
        window.dispatchEvent(new Event('focus'))
      })

      act(() => {
        vi.advanceTimersByTime(200_000)
      })

      expect(usePasswordVaultStore.getState().isUnlocked).toBe(true)
    })

    it('locks immediately on focus if elapsed time since blur >= 5 minutes', async () => {
      usePasswordVaultStore.setState({
        isUnlocked: true,
        keyIV: keyiv,
      })

      renderWithHosts(createElement(AutoLockHost, { timeout: 300_000 }))

      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now)

      act(() => {
        window.dispatchEvent(new Event('blur'))
      })

      vi.spyOn(Date, 'now').mockReturnValue(now + 360_000)

      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        await Promise.resolve()
      })

      expect(usePasswordVaultStore.getState().isUnlocked).toBe(false)
    })
  })

  // ---------------------------------------------------------------- GroupTree & GroupTreeNode
  describe('GroupTree and GroupTreeNode Components', () => {
    const mockGroups: PasswordGroup[] = [
      {
        id: 'grp-root',
        name: '工作项目',
        parentId: '',
        sort: 1,
        createdAt: 1000,
        updatedAt: 1000,
        childs: [
          {
            id: 'grp-sub1',
            name: 'Cloudflare',
            parentId: 'grp-root',
            sort: 1,
            createdAt: 1000,
            updatedAt: 1000,
            childs: [],
          },
        ],
      },
      {
        id: 'grp-personal',
        name: '个人生活',
        parentId: '',
        sort: 2,
        createdAt: 1000,
        updatedAt: 1000,
        childs: [],
      },
    ]

    const mockAccounts: PasswordAccount[] = [
      {
        id: 'acc-1',
        groupId: 'grp-sub1',
        title: 'CF-Token',
        username: 'user@example.com',
        password: 'pass',
        link: '',
        remark: '',
        isFavorite: false,
        sort: 1,
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        id: 'acc-2',
        groupId: 'grp-personal',
        title: 'Netflix',
        username: 'personal',
        password: 'pass',
        link: '',
        remark: '',
        isFavorite: false,
        sort: 1,
        createdAt: 1000,
        updatedAt: 1000,
      },
    ]

    beforeEach(() => {
      usePasswordVaultStore.setState({
        isUnlocked: true,
        keyIV: keyiv,
        groups: [
          mockGroups[0],
          mockGroups[0].childs![0],
          mockGroups[1],
        ],
        groupTree: mockGroups,
        accounts: mockAccounts,
        selectedGroupId: 'grp-root',
      })
    })

    it('renders multi-level group tree with indentation and accounts badge', () => {
      renderWithHosts(createElement(GroupTree))

      const rootNode = document.querySelector('[data-testid="group-tree-node-grp-root"]')
      expect(rootNode).toBeTruthy()
      expect(rootNode?.getAttribute('data-depth')).toBe('1')

      const subNode = document.querySelector('[data-testid="group-tree-node-grp-sub1"]')
      expect(subNode).toBeTruthy()
      expect(subNode?.getAttribute('data-depth')).toBe('2')
      expect(subNode?.textContent).toContain('1')
    })

    it('names the toggle for its state and folds the branch back', () => {
      renderWithHosts(createElement(GroupTree))

      const rootNode = document.querySelector('[data-testid="group-tree-node-grp-root"]')!
      const toggleBtn = rootNode.querySelector<HTMLButtonElement>('[data-testid="group-toggle"]')!
      const expandedName = toggleBtn.getAttribute('aria-label')
      expect(expandedName).toBeTruthy()

      act(() => {
        toggleBtn.click()
      })

      expect(document.querySelector('[data-testid="group-tree-node-grp-sub1"]')).toBeNull()

      // The name is locale text, so the test asks that it exists and moves with the state — not what it says.
      const collapsedName = toggleBtn.getAttribute('aria-label')
      expect(collapsedName).toBeTruthy()
      expect(collapsedName).not.toBe(expandedName)

      act(() => {
        toggleBtn.click()
      })

      expect(document.querySelector('[data-testid="group-tree-node-grp-sub1"]')).toBeTruthy()
    })

    it('blocks deletion of group with child groups', async () => {
      const toastSpy = vi.spyOn(useUi.getState(), 'toast')

      renderWithHosts(createElement(GroupTree))
      const rootNode = document.querySelector('[data-testid="group-tree-node-grp-root"]')!

      act(() => {
        rootNode.querySelector('div')?.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            clientX: 100,
            clientY: 100,
          }),
        )
      })

      const deleteMenuItem = [...document.querySelectorAll('[role="menu"] button')].find(
        (b) => b.textContent?.includes(t('tools.password.group.delete')),
      )
      expect(deleteMenuItem).toBeTruthy()

      await act(async () => {
        deleteMenuItem?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })

      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: t('tools.password.group.delete_has_children'),
          tone: 'warning',
        }),
      )
    })

    it('blocks deletion of group containing accounts', async () => {
      const toastSpy = vi.spyOn(useUi.getState(), 'toast')

      renderWithHosts(createElement(GroupTree))
      const personalNode = document.querySelector('[data-testid="group-tree-node-grp-personal"]')!

      act(() => {
        personalNode.querySelector('div')?.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            clientX: 100,
            clientY: 100,
          }),
        )
      })

      const deleteMenuItem = [...document.querySelectorAll('[role="menu"] button')].find(
        (b) => b.textContent?.includes(t('tools.password.group.delete')),
      )

      await act(async () => {
        deleteMenuItem?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })

      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: t('tools.password.group.delete_has_accounts'),
          tone: 'warning',
        }),
      )
    })

    it('supports HTML5 drag and drop of accounts onto a group node', async () => {
      const moveSpy = vi.spyOn(passwordApi, 'updateAccount').mockResolvedValue({} as any)

      renderWithHosts(createElement(GroupTree))
      const personalNode = document.querySelector('[data-testid="group-tree-node-grp-personal"]')!.querySelector('div')!

      const dropEvent = new Event('drop', { bubbles: true }) as any
      dropEvent.dataTransfer = {
        getData: (type: string) => {
          if (type === 'text/inkstone-password-account-id') return 'acc-1'
          return ''
        },
      }

      await act(async () => {
        personalNode.dispatchEvent(dropEvent)
      })

      expect(moveSpy).toHaveBeenCalledWith('acc-1', expect.objectContaining({ groupId: 'grp-personal' }))
    })

    it('supports HTML5 drag and drop of groups to re-parent', async () => {
      const updateGroupSpy = vi.spyOn(passwordApi, 'updateGroup').mockResolvedValue({} as any)

      renderWithHosts(createElement(GroupTree))
      const personalNode = document.querySelector('[data-testid="group-tree-node-grp-personal"]')!.querySelector('div')!

      const dropEvent = new Event('drop', { bubbles: true }) as any
      dropEvent.dataTransfer = {
        getData: (type: string) => {
          if (type === 'text/inkstone-password-group-id') return 'grp-sub1'
          return ''
        },
      }

      await act(async () => {
        personalNode.dispatchEvent(dropEvent)
      })

      expect(updateGroupSpy).toHaveBeenCalledWith('grp-sub1', { parentId: 'grp-personal' })
    })

    it('prevents circular group nesting (dropping into own child)', async () => {
      const toastSpy = vi.spyOn(useUi.getState(), 'toast')

      renderWithHosts(createElement(GroupTree))
      const subNode = document.querySelector('[data-testid="group-tree-node-grp-sub1"]')!.querySelector('div')!

      const dropEvent = new Event('drop', { bubbles: true }) as any
      dropEvent.dataTransfer = {
        getData: (type: string) => {
          if (type === 'text/inkstone-password-group-id') return 'grp-root'
          return ''
        },
      }

      await act(async () => {
        subNode.dispatchEvent(dropEvent)
      })

      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: t('tools.password.group.cannot_move_into_child'),
          tone: 'warning',
        }),
      )
    })

    it('enforces maximum depth limit of 7 levels', () => {
      expect(MAX_GROUP_TREE_DEPTH).toBe(7)

      const maxDepthGroup: PasswordGroup = {
        id: 'depth-7',
        name: 'Deepest',
        parentId: 'parent-6',
        sort: 1,
        createdAt: 1000,
        updatedAt: 1000,
      }

      renderWithHosts(
        createElement(GroupTreeNode, {
          group: maxDepthGroup,
          onSetIcon: () => {},
          depth: 7,
          selectedGroupId: null,
          expandedIds: new Set<string>(),
          accountCountMap: {},
          onSelect: vi.fn(),
          onToggleExpand: vi.fn(),
          onNewChild: vi.fn(),
          onRename: vi.fn(),
          onDelete: vi.fn(),
          onExport: vi.fn(),
          onImport: vi.fn(),
          onMoveGroup: vi.fn(),
          onMoveAccount: vi.fn(),
        }),
      )

      expect(document.querySelector('[data-testid="group-new-child-btn"]')).toBeNull()
    })
  })

  // ---------------------------------------------------------------- ToolsSidebar
  describe('ToolsSidebar Integration', () => {
    it('mounts GroupTree inside the password sidebar slot', () => {
      renderWithHosts(createElement(ToolsSidebar))

      const slot = document.querySelector('[data-testid="tools-password-group-tree-slot"]')
      expect(slot).toBeTruthy()

      const groupTree = slot?.querySelector('[data-testid="password-group-tree"]')
      expect(groupTree).toBeTruthy()
    })
  })
})
