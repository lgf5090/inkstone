// @vitest-environment jsdom
/**
 * The key ring's own screen.
 *
 * Three claims, none of them about markup: the ring is read only when the section is opened, a key is
 * never shown back once written, and the actions send what they say they send. The plaintext claim is the
 * one worth a test of its own — a screen that echoed a key would put it in a screenshot, a screen share
 * and the browser's own form history.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantProvider, AssistantProviderKey } from '@shared/assistant'
import { initI18n, t } from '../../lib/i18n'
import { installTestGlobals } from '../../lib/test-render'
import { api } from '../../lib/api'
import { useUi } from '../../store/ui'
import { ProviderKeys, type ProviderWallet } from './ProviderKeys'

vi.mock('../../components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../components/overlay')>(),
  confirm: async () => true,
}))

let root: Root
let container: HTMLDivElement

/**
 * The card's wallet, emptied.
 *
 * These cases are about the ring — what it reads, what it sends, what it never echoes. The numbers the
 * wallet carries are the card's own claim and are pinned in `wired-surfaces.test.ts`.
 */
const wallet = (): ProviderWallet => ({ balances: null, problem: null, busy: false, reload: async () => {} })

function provider(over: Partial<AssistantProvider> = {}): AssistantProvider {
  return {
    id: 'p1', label: 'Example', protocol: 'openai', baseUrl: 'https://api.example.com', endpoints: {},
    hasKey: true, icon: '', keyHint: '9876', keyLastUsedAt: null, reasoningDialect: null, sticky: false, createdAt: 1, updatedAt: 1, ...over,
  }
}

function key(over: Partial<AssistantProviderKey> = {}): AssistantProviderKey {
  return {
    id: 'k1', providerId: 'p1', label: 'second', hasKey: true, keyHint: '4321', enabled: true,
    lastUsedAt: null, errorCount: 0, lastError: null, coolingUntil: null, createdAt: 1, updatedAt: 1, ...over,
  }
}

const buttons = () => [...document.body.querySelectorAll<HTMLButtonElement>('button')]
const byText = (label: string) => buttons().find((node) => node.textContent?.trim() === label)
/** The section's own trigger, which is the only button that both names the ring and owns a panel. */
const trigger = () => buttons().find((node) => node.textContent?.includes(t('assistant.keys.title')))
const box = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)

function type(node: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(node, value)
  node.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  installTestGlobals()
  await initI18n()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

describe('the keys a provider rotates through', () => {
  it('reads the ring only once the section is opened, and never shows a key back', async () => {
    const list = vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({ keys: [key()], probes: [], primaryLastUsedAt: null })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider(), wallet: wallet() })) })
    // The panel is closed, so the request has not been made and the row is not on screen.
    expect(list).not.toHaveBeenCalled()
    expect(document.body.textContent).not.toContain('second')

    await act(async () => { trigger()!.click() })
    expect(list).toHaveBeenCalledWith('p1')
    expect(document.body.textContent).toContain('second')
    // The last four characters are the whole of what is kept: enough to tell two keys apart, useless to
    // anyone reading over a shoulder, and the only form the secret ever takes on screen.
    expect(document.body.textContent).toContain('4321')
    expect(document.body.textContent).toContain('9876')
    // The provider's own key is described the same way the provider row and the edit form describe it.
    expect(document.body.textContent).toContain(t('assistant.settings.key_stored_hint', { hint: '9876' }))
  })

  it('still says a stored key exists when the store kept no last-four hint', async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({ keys: [], probes: [], primaryLastUsedAt: null })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider({ icon: '', keyHint: '' }), wallet: wallet() })) })
    await act(async () => { trigger()!.click() })
    // No mask is available, but the row must not read as a missing key.
    expect(document.body.textContent).toContain(t('assistant.settings.key_stored'))
    expect(document.body.textContent).not.toContain(t('assistant.settings.key_missing'))
  })

  it('sends a new key with its label, and takes the secret back off the form', async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({ keys: [], probes: [], primaryLastUsedAt: null })
    const created = vi.spyOn(api.assistant, 'createProviderKey').mockResolvedValue({ key: key() })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider(), wallet: wallet() })) })
    await act(async () => { trigger()!.click() })
    await act(async () => { byText(t('assistant.keys.add'))!.click() })

    act(() => { type(box(t('assistant.keys.label'))!, 'third') })
    act(() => { type(box(t('assistant.keys.secret'))!, 'sk-third-0000') })
    await act(async () => { byText(t('assistant.model.save'))!.click() })

    expect(created).toHaveBeenCalledWith('p1', { label: 'third', apiKey: 'sk-third-0000' })
    // The form closes on success, which is also what keeps the typed secret out of the DOM afterwards.
    expect(box(t('assistant.keys.secret'))).toBeNull()
  })

  it('switches a key off without touching the others', async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({ keys: [key()], probes: [], primaryLastUsedAt: null })
    const patched = vi.spyOn(api.assistant, 'updateProviderKey').mockResolvedValue({ key: key({ enabled: false }) })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider(), wallet: wallet() })) })
    await act(async () => { trigger()!.click() })

    const toggle = document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${t('assistant.keys.enabled', { label: 'second' })}"]`)
    expect(toggle).toBeTruthy()
    expect(toggle!.getAttribute('aria-checked')).toBe('true')
    await act(async () => { toggle!.click() })
    expect(patched).toHaveBeenCalledWith('p1', 'k1', { enabled: false })
  })

  it('says a provider with no key at all is missing one rather than showing a blank', async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({ keys: [], probes: [], primaryLastUsedAt: null })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider({ hasKey: false, icon: '', keyHint: '' }), wallet: wallet() })) })
    await act(async () => { trigger()!.click() })
    expect(document.body.textContent).toContain(t('assistant.settings.key_missing'))
  })

  it('renames a key that is already stored, and sends nothing but the name', async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({ keys: [key()], probes: [], primaryLastUsedAt: null })
    const patched = vi.spyOn(api.assistant, 'updateProviderKey').mockResolvedValue({ key: key({ label: 'laptop' }) })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider(), wallet: wallet() })) })
    await act(async () => { trigger()!.click() })

    const pencil = document.querySelector<HTMLButtonElement>(
      `button[aria-label="${t('assistant.keys.rename', { label: 'second' })}"]`,
    )
    expect(pencil, 'the row offers no way to name it').toBeTruthy()
    await act(async () => { pencil!.click() })
    act(() => { type(box(t('assistant.keys.label'))!, 'laptop') })
    await act(async () => { byText(t('assistant.model.save'))!.click() })

    // One field in the body: renaming must not read as a chance to re-send or clear the secret.
    expect(patched).toHaveBeenCalledWith('p1', 'k1', { label: 'laptop' })
    // The row goes back to being a row once the name is in.
    expect(box(t('assistant.keys.label'))).toBeNull()
  })
})

describe('asking the provider whether a key still works', () => {
  it('offers the test only once the ring is open, and shows which key failed', async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({ keys: [key()], probes: [], primaryLastUsedAt: null })
    const probe = vi.spyOn(api.assistant, 'probeProviderKeys').mockResolvedValue({
      results: [
        { keyId: '', label: '', keyHint: '9876', outcome: 'passed', reason: null, latencyMs: 120, probedAt: 1 },
        { keyId: 'k1', label: 'second', keyHint: '4321', outcome: 'failed', reason: 'invalid_credential', latencyMs: 40, probedAt: 1 },
      ],
    })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider(), wallet: wallet() })) })
    // Nothing to ask about while the section is closed.
    expect(byText(t('assistant.keys.probe'))).toBeUndefined()

    await act(async () => { trigger()!.click() })
    await act(async () => { byText(t('assistant.keys.probe'))!.click() })

    expect(probe).toHaveBeenCalledWith('p1')
    expect(document.body.textContent).toContain(t('assistant.keys.probe_passed'))
    expect(document.body.textContent).toContain(t('assistant.keys.probe_failed'))
    // The passing row carries its round-trip, which is the only number that separates two working keys.
    expect(document.body.textContent).toContain(t('assistant.keys.probe_latency', { ms: 120 }))
  })

  it('offers to disable the refused keys, and switches each one off', async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({
      keys: [key(), key({ id: 'k2', label: 'third', keyHint: '1111' })],
      probes: [],
      primaryLastUsedAt: null,
    })
    vi.spyOn(api.assistant, 'probeProviderKeys').mockResolvedValue({
      results: [
        { keyId: '', label: '', keyHint: '9876', outcome: 'passed', reason: null, latencyMs: 10, probedAt: 1 },
        { keyId: 'k1', label: 'second', keyHint: '4321', outcome: 'failed', reason: 'invalid_credential', latencyMs: 10, probedAt: 1 },
        { keyId: 'k2', label: 'third', keyHint: '1111', outcome: 'failed', reason: 'invalid_credential', latencyMs: 10, probedAt: 1 },
      ],
    })
    const patched = vi.spyOn(api.assistant, 'updateProviderKey').mockImplementation(async (_id, keyId, body) => ({
      key: key({ id: keyId, enabled: body.enabled ?? true }),
    }))
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider(), wallet: wallet() })) })
    expect(byText(t('assistant.keys.disable_invalid', { count: 2 }))).toBeUndefined()

    await act(async () => { trigger()!.click() })
    await act(async () => { byText(t('assistant.keys.probe'))!.click() })
    const disable = byText(t('assistant.keys.disable_invalid', { count: 2 }))
    expect(disable, 'the ring offers no way to act on a refused key').toBeTruthy()
    await act(async () => { disable!.click() })

    expect(patched).toHaveBeenCalledTimes(2)
    expect(patched).toHaveBeenCalledWith('p1', 'k1', { enabled: false })
    expect(patched).toHaveBeenCalledWith('p1', 'k2', { enabled: false })
  })

  it('keeps a stored result after a reload, so a bad key stays marked', async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({
      keys: [key()],
      probes: [{ keyId: 'k1', outcome: 'inconclusive', reason: 'rate_limited', latencyMs: 40, probedAt: 1 }],
      primaryLastUsedAt: null,
    })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider(), wallet: wallet() })) })
    await act(async () => { trigger()!.click() })
    // "Cannot tell" is kept as its own word: it is not a pass and must not read as a failure either.
    expect(document.body.textContent).toContain(t('assistant.keys.probe_unknown'))
    expect(document.body.textContent).not.toContain(t('assistant.keys.probe_failed'))
  })
})

describe('copying a key without showing it', () => {
  const SECRET = 'sk-copy-only-000000000000'

  const openPanel = async () => {
    vi.spyOn(api.assistant, 'providerKeys').mockResolvedValue({ keys: [], probes: [], primaryLastUsedAt: null })
    vi.spyOn(api.assistant, 'revealTicket').mockResolvedValue({ ticket: 'reveal-ticket', expiresAt: Date.now() + 60_000 })
    vi.spyOn(api.assistant, 'revealProviderKey').mockResolvedValue({ key: SECRET, keyHint: '0000' })
    await act(async () => { root.render(createElement(ProviderKeys, { provider: provider(), wallet: wallet() })) })
    await act(async () => { trigger()!.click() })
    return document.querySelector<HTMLButtonElement>(`button[aria-label="${t('assistant.keys.copy')}"]`)!
  }

  const finishStepUp = async () => {
    const input = document.querySelector<HTMLInputElement>('#key-reveal-password')
    expect(input, 'copying plaintext asks for the current password').toBeTruthy()
    await act(async () => { type(input!, 'current-password') })
    await act(async () => {
      byText(t('assistant.keys.reveal_password_confirm'))!.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }

  it('announces a successful copy and keeps the secret off the screen', async () => {
    useUi.setState({ toasts: [] })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } })
    try {
      const copy = await openPanel()
      await act(async () => { copy.click() })
      await finishStepUp()
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
    }
    expect(useUi.getState().toasts.some((entry) => entry.title === t('assistant.keys.copied'))).toBe(true)
    expect(document.body.textContent).not.toContain(SECRET)
  })

  it('explains the plaintext when the browser refuses the clipboard', async () => {
    useUi.setState({ toasts: [] })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new Error('refused') } },
    })
    try {
      const copy = await openPanel()
      await act(async () => { copy.click() })
      await finishStepUp()
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard')
    }
    expect(useUi.getState().toasts.some((entry) => entry.title === t('assistant.keys.copy_failed'))).toBe(true)
    expect(document.body.textContent).toContain(SECRET)
  })
})
