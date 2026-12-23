// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../../lib/i18n'
import { installTestGlobals, renderElement } from '../../../lib/test-render'
import { passwordApi } from './api'
import { usePasswordVaultStore } from './store'
import { PasswordGeneratorForm } from './PasswordGeneratorModal'
import { TotpCodeLine } from './TotpCodeLine'
import { ReauthDialog } from './ReauthDialog'
import { GroupIconPicker } from './GroupIconPicker'
import { PasswordHealthView } from './PasswordHealthView'
import type { PasswordGroup } from '@shared/tools/password/types'

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function findButton(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find((button) =>
    button.textContent?.includes(text),
  ) as HTMLButtonElement | undefined
}

describe('password manager QA components', () => {
  beforeEach(() => {
    installTestGlobals()
    initI18n()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('PasswordGeneratorForm switches between password, passphrase and username modes', async () => {
    const view = renderElement(createElement(PasswordGeneratorForm))
    await act(async () => {
      await delay(10)
    })

    const output = document.querySelector('[data-testid="generated-password-output"]')!
    expect(output.textContent?.trim().length).toBe(16)

    const passphraseButton = findButton(t('tools.password.generator.mode_passphrase'))!
    expect(passphraseButton).toBeTruthy()
    await act(async () => {
      passphraseButton.click()
    })
    expect(document.querySelector('[data-testid="generator-passphrase-options"]')).not.toBeNull()
    expect(output.textContent).toContain('-')

    const usernameButton = findButton(t('tools.password.generator.mode_username'))!
    await act(async () => {
      usernameButton.click()
    })
    expect(output.textContent?.trim()).toMatch(/^[a-z]+_[a-z]+_\d{4}$/)
    view.unmount()
  })

  it('TotpCodeLine shows HOTP codes and advances the persisted counter', async () => {
    const onAdvance = vi.fn()
    const secret = `otpauth://hotp/x?secret=${RFC_SECRET}&counter=0`
    const view = renderElement(createElement(TotpCodeLine, { secret, onAdvanceHotp: onAdvance }))
    expect(document.querySelector('[data-testid="totp-code"]')?.textContent).toBe('755 224')

    const advance = document.querySelector('[data-testid="totp-hotp-advance"]') as HTMLButtonElement
    await act(async () => {
      advance.click()
    })
    expect(onAdvance).toHaveBeenCalledTimes(1)
    expect(String(onAdvance.mock.calls[0]?.[0])).toContain('counter=1')
    view.unmount()
  })

  it('ReauthDialog submits the password and forwards the confirm token', async () => {
    vi.spyOn(passwordApi, 'reauth').mockResolvedValue({
      token: 'confirm-token',
      expiresInMs: 120000,
    })
    const onAuthorized = vi.fn()
    const view = renderElement(
      createElement(ReauthDialog, {
        open: true,
        onClose: vi.fn(),
        onAuthorized,
        action: 'backup-delete',
        targetId: 'b-1',
      }),
    )

    const input = document.querySelector('[data-testid="reauth-password"]') as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(input, 'master-password')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const form = input.closest('form')!
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(passwordApi.reauth).toHaveBeenCalledWith('master-password', 'backup-delete', 'b-1')
    expect(onAuthorized).toHaveBeenCalledWith('confirm-token')
    view.unmount()
  })

  it('GroupIconPicker saves the chosen icon and closes', async () => {
    const updateGroup = vi.fn().mockResolvedValue(undefined)
    usePasswordVaultStore.setState({ updateGroup })
    const onClose = vi.fn()
    const group: PasswordGroup = {
      id: 'g-1',
      name: 'Work',
      parentId: '',
      sort: 0,
      createdAt: 1,
      updatedAt: 1,
    }
    const view = renderElement(createElement(GroupIconPicker, { group, onClose }))
    const clear = document.querySelector('[data-testid="group-icon-clear"]') as HTMLButtonElement
    await act(async () => {
      clear.click()
    })
    expect(updateGroup).toHaveBeenCalledWith('g-1', { icon: '' })
    expect(onClose).toHaveBeenCalled()
    view.unmount()
  })

  it('PasswordHealthView loads the whole vault and renders empty state without crashing', async () => {
    const ensureAllAccounts = vi.fn().mockResolvedValue(undefined)
    usePasswordVaultStore.setState({
      ensureAllAccounts,
      accounts: [],
      decryptedAccounts: {},
    })
    const view = renderElement(createElement(PasswordHealthView))
    await act(async () => {
      await delay(20)
    })
    expect(ensureAllAccounts).toHaveBeenCalled()
    expect(document.body.textContent).toContain(t('tools.password.health.title'))
    view.unmount()
  })
})