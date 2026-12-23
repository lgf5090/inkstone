// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type ChannelState } from '@shared/subscriptions/model'
import { initI18n, t } from '../../lib/i18n'
import { installTestGlobals } from '../../lib/test-render'
import { SubscriptionSettings } from './SubscriptionSettings'

let root: Root
let host: HTMLElement

const telegram: ChannelState = {
  kind: 'telegram', enabled: false, configured: true, hint: '••••1234',
  config: { chatId: '42' }, configuredFields: ['botToken'],
  lastTestAt: '2026-11-28T08:00:00.000Z', lastTestStatus: 'success', lastTestError: '',
}

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

async function show(onSaveChannel = vi.fn(async () => telegram as ChannelState | null), channels: ChannelState[] = [telegram]): Promise<void> {
  await act(async () => {
    root.render(createElement(SubscriptionSettings, {
      settings: DEFAULT_SETTINGS,
      channels,
      currencies: [],
      categories: [],
      onClose: () => {},
      onSaveSettings: async () => true,
      onSaveChannel,
      onClearChannel: async () => true,
      onTestChannel: async () => {},
      onRotateToken: async () => null,
      onRotateCalendarToken: async () => null,
      onDiagnostics: () => {},
    }))
  })
  const channelsTab = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === t('subscriptions.settings.channels'))
  expect(channelsTab).toBeTruthy()
  await act(async () => { channelsTab!.click() })
}

describe('channel configuration', () => {
  it('expands from the named channel and shows safe saved values', async () => {
    await show()
    const trigger = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes(t('subscriptions.channel.telegram')))
    expect(trigger).toBeTruthy()
    await act(async () => { trigger!.click() })
    const chat = [...document.querySelectorAll<HTMLInputElement>('input')]
      .find((input) => input.value === '42')
    expect(chat).toBeTruthy()
    expect(document.body.textContent).toContain(t('subscriptions.channel.secret_configured'))
    expect(document.body.textContent).toContain(t('subscriptions.channel.tested_at', { time: '2026-11-28 16:00:00' }))
  })

  it('marks a sensitive field for clearing and submits that intent', async () => {
    const onSave = vi.fn(async () => telegram)
    await show(onSave)
    await act(async () => {
      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.includes(t('subscriptions.channel.telegram')))!
        .click()
    })
    const clear = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-label') === t('subscriptions.channel.clear_field', { field: t('subscriptions.field.bot_token') }))
    expect(clear).toBeTruthy()
    await act(async () => { clear!.click() })
    expect(document.body.textContent).toContain(t('subscriptions.channel.clear_pending'))
    await act(async () => {
      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === t('subscriptions.channel.save'))!
        .click()
    })
    expect(onSave).toHaveBeenCalledWith('telegram', expect.objectContaining({ clearFields: ['botToken'] }))
  })

  const openTelegram = async (): Promise<void> => {
    await act(async () => {
      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.includes(t('subscriptions.channel.telegram')))!
        .click()
    })
  }

  const type = async (input: HTMLInputElement, text: string): Promise<void> => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  const clickSave = async (): Promise<void> => {
    await act(async () => {
      [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === t('subscriptions.channel.save'))!
        .click()
    })
  }

  it('refills non-secret fields from the saved channel and keeps secrets blank', async () => {
    const saved: ChannelState = {
      ...telegram,
      enabled: true,
      config: { chatId: '99', botToken: '' },
      configuredFields: ['botToken'],
    }
    const onSave = vi.fn(async () => saved)
    await show(onSave)
    await openTelegram()
    const chat = [...document.querySelectorAll<HTMLInputElement>('input')].find((input) => input.value === '42')!
    const secret = [...document.querySelectorAll<HTMLInputElement>('input')].find((input) => input.type === 'password')!
    await type(chat, '99')
    await type(secret, 'new-token')
    await clickSave()
    expect(onSave).toHaveBeenCalledWith('telegram', expect.objectContaining({
      config: { chatId: '99', botToken: 'new-token' },
    }))
    const inputs = [...document.querySelectorAll<HTMLInputElement>('input')]
    expect(inputs.some((input) => input.value === '99')).toBe(true)
    expect(inputs.find((input) => input.type === 'password')?.value).toBe('')
    expect(document.body.textContent).toContain(t('subscriptions.channel.secret_configured'))
  })

  it('keeps the draft in the boxes when saving fails', async () => {
    const onSave = vi.fn(async () => null)
    await show(onSave)
    await openTelegram()
    const chat = [...document.querySelectorAll<HTMLInputElement>('input')].find((input) => input.value === '42')!
    await type(chat, '77')
    await clickSave()
    expect(onSave).toHaveBeenCalledTimes(1)
    expect([...document.querySelectorAll<HTMLInputElement>('input')].some((input) => input.value === '77')).toBe(true)
  })

  it('follows the refreshed channel enabled state from the parent', async () => {
    const telegramToggle = (): HTMLElement => {
      const trigger = [...document.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent?.includes(t('subscriptions.channel.telegram')))
      return trigger!.parentElement!.querySelector<HTMLElement>('[role="switch"]')!
    }
    await show(undefined, [{ ...telegram, enabled: false }])
    expect(telegramToggle().getAttribute('aria-checked')).toBe('false')
    await show(undefined, [{ ...telegram, enabled: true }])
    expect(telegramToggle().getAttribute('aria-checked')).toBe('true')
  })
})
