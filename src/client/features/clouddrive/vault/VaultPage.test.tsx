// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { VaultPage } from './VaultPage'

const api = vi.hoisted(() => ({ unlockVault: vi.fn(), createVault: vi.fn(), lockVault: vi.fn(), deleteVault: vi.fn() }))
const setToken = vi.hoisted(() => vi.fn())
const toast = vi.hoisted(() => vi.fn())

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>()
  return { ...actual, clouddriveApi: { ...actual.clouddriveApi, ...api }, setVaultUnlockToken: setToken }
})
vi.mock('../store', () => ({
  useCloudDriveStore: (selector: (state: unknown) => unknown) => selector({
    bootstrap: { mounts: [{ id: 'primary', name: 'Cloud Drive', storageId: 'primary', enabled: true, readOnly: false }] },
  }),
}))
vi.mock('../../../store/ui', () => ({ useUi: (selector: (state: unknown) => unknown) => selector({ toast }) }))

let view: RenderedElement | null = null

function setValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve()
  })
}

beforeEach(async () => {
  await initI18n()
  api.unlockVault.mockReset().mockResolvedValue({ token: 'vault-token', expiresAt: Date.now() + 600_000 })
  setToken.mockReset()
  toast.mockReset()
}, 20_000)
afterEach(() => {
  act(() => view?.unmount())
  view = null
})

describe('VaultPage unlock state', () => {
  it('clears the token and locked state when the target path changes', async () => {
    view = renderElement(createElement(VaultPage))
    const inputs = [...view.container.querySelectorAll<HTMLInputElement>('input')]
    act(() => {
      setValue(inputs[1]!, 'vault-password')
      setValue(inputs[2]!, 'account-password')
    })
    await settle()
    const unlock = [...view.container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes(t('clouddrive.vault.unlock')))!
    act(() => unlock.click())
    await settle()
    expect(setToken).toHaveBeenCalledWith('vault-token')
    expect(view.container.textContent).toContain(t('clouddrive.vault.open'))

    act(() => setValue(inputs[0]!, '/Other'))
    await settle()
    expect(setToken).toHaveBeenLastCalledWith(null)
    expect(view.container.textContent).toContain(t('clouddrive.vault.closed'))
  })
})
