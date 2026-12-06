/**
 * How long a revealed credential stays on screen.
 *
 * The summary never carries plaintext: the dialog shows a mask until the reader enters the current
 * account password. The interesting question after that is when the secret stops showing: it leaves
 * after a minute, and it leaves again when the dialog closes.
 */
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { CloudflareAccount } from '@shared/cloudflare/model'
import { CredentialsDialog } from '../src/client/features/cloudflare/screens/accounts/CredentialsDialog'
import { cfT } from '../src/client/features/cloudflare/i18n'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals } from '../src/client/lib/test-render'

vi.mock('../src/client/features/cloudflare/api/accounts', () => ({
  accountsApi: {
    credentials: vi.fn(async () => ({
      id: 'a1',
      name: 'One',
      auth_type: 'token',
      email: null,
      cf_account_id: null,
      api_token: '••••oken',
      api_key: null,
      has_api_token: true,
      has_api_key: false,
    })),
    revealCredentials: vi.fn(async () => ({
      id: 'a1',
      api_token: 'tok-secret',
      api_key: null,
    })),
  },
}))

const ACCOUNT: CloudflareAccount = {
  id: 'a1',
  user_id: 'u1',
  name: 'One',
  auth_type: 'token',
  email: null,
  cf_account_id: null,
  is_active: 1,
  enabled_features: '',
  available_features: '',
  plan: '',
  has_credentials: 1,
  is_demo: false,
  created_at: 1,
  updated_at: 1,
}

let root: Root
let container: HTMLDivElement

async function flush(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
}

function inputs(): HTMLInputElement[] {
  return [...document.body.querySelectorAll<HTMLInputElement>('input')]
}

function secretFields(): HTMLInputElement[] {
  return inputs().filter((field) => field.value === 'tok-secret')
}

async function mount(open: boolean): Promise<void> {
  act(() => {
    root.render(createElement(StrictMode, null, createElement(CredentialsDialog, {
      open,
      account: ACCOUNT,
      onClose: () => {},
    })))
  })
  await flush()
}

function setValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function reveal(): Promise<void> {
  const password = document.body.querySelector<HTMLInputElement>('input[type=password]')
  if (!password) throw new Error('no password field before the reveal')
  await act(async () => { setValue(password, 'correct horse') })
  const button = [...document.body.querySelectorAll('button')]
    .find((item) => item.textContent?.trim() === cfT('cloudflare.accounts.cred_reveal_action'))
  if (!button) throw new Error('no reveal control')
  await act(async () => { button.click() })
  await flush()
}

beforeEach(async () => {
  vi.useFakeTimers()
  installTestGlobals()
  await initI18n()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('the credential viewer', () => {
  it('shows a mask, reveals only after the password, then takes the secret away by itself', async () => {
    const { accountsApi } = await import('../src/client/features/cloudflare/api/accounts')
    await mount(true)
    expect(inputs().some((field) => field.value === '••••oken')).toBe(true)
    expect(secretFields()).toHaveLength(0)

    await reveal()
    expect(secretFields().map((field) => field.value)).toEqual(['tok-secret'])
    expect((accountsApi.revealCredentials as Mock)).toHaveBeenCalledWith('a1', 'correct horse')

    act(() => { vi.advanceTimersByTime(59_000) })
    expect(secretFields()).toHaveLength(1)

    act(() => { vi.advanceTimersByTime(1_000) })
    expect(secretFields()).toEqual([])
    expect(document.body.textContent).toContain(cfT('cloudflare.accounts.cred_hidden'))
    expect(document.body.querySelector('input[type=password]')).not.toBeNull()
  })

  it('drops the secret as soon as the dialog closes', async () => {
    await mount(true)
    await reveal()
    expect(secretFields()).toHaveLength(1)
    await mount(false)
    expect(secretFields()).toEqual([])
  })
})
