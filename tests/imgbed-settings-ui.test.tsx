// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { PageSettingsForm } from '../src/client/features/imgbed/settings/forms'
import { SettingsPage } from '../src/client/features/imgbed/settings/SettingsPage'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function setInput(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!setter) throw new Error('missing input value setter')
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function settle(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 30 && !predicate(); attempt += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }
}

let rendered: RenderedElement | null = null

beforeAll(async () => { await initI18n() }, 30_000)
beforeEach(() => { installTestGlobals() })
afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.unstubAllGlobals()
})

describe('imgbed settings UI', () => {
  it('shows a retry action when a settings group fails to load', async () => {
    let fail = true
    vi.stubGlobal('fetch', vi.fn(async () => fail
      ? new Response('{}', { status: 500 })
      : jsonResponse({ value: { announcement: '' } })))
    rendered = renderElement(createElement(PageSettingsForm))
    await settle(() => Boolean(rendered?.container.querySelector('button')))
    expect(rendered.container.textContent).not.toContain(t('imgbed.settings.announcement'))
    fail = false
    const retry = rendered.container.querySelector('button')
    expect(retry?.textContent).toBe(t('imgbed.common.retry'))
    await act(async () => { retry!.click() })
    await settle(() => rendered!.container.textContent!.includes(t('imgbed.settings.announcement')))
    expect(rendered.container.querySelector('textarea')).not.toBeNull()
  })

  it('validates token fields, prevents duplicate submission and resets errors on close', async () => {
    let releaseCreate: ((response: Response) => void) | undefined
    const createCalls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/imgbed/manage/stats')) return new Response('{}', { status: 500 })
      if (url.endsWith('/api/imgbed/settings/security')) return new Response('{}', { status: 500 })
      if (url.endsWith('/api/imgbed/tokens') && init?.method === 'POST') {
        createCalls.push(url)
        return await new Promise<Response>((resolve) => { releaseCreate = resolve })
      }
      return jsonResponse({ tokens: [] })
    }))
    rendered = renderElement(createElement(SettingsPage))
    await settle(() => Boolean(rendered?.container.querySelector('[role=tab]')))
    const security = Array.from(rendered.container.querySelectorAll<HTMLButtonElement>('[role=tab]')).find((button) => button.textContent === t('imgbed.settings.security'))
    await act(async () => { security!.click() })
    await settle(() => Array.from(rendered!.container.querySelectorAll<HTMLButtonElement>('button')).some((button) => button.textContent === t('imgbed.settings.create_token')))
    const open = Array.from(rendered.container.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === t('imgbed.settings.create_token'))
    await act(async () => { open!.click() })
    await settle(() => Boolean(document.querySelector('[role=dialog]')))
    const dialog = document.querySelector('[role=dialog]') as HTMLElement
    const name = dialog.querySelector('input:not([type=checkbox])') as HTMLInputElement
    const submitDialog = async (target: HTMLElement) => {
      const form = target.querySelector('form') as HTMLFormElement
      await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    }
    await submitDialog(dialog)
    expect(dialog.textContent).toContain(t('imgbed.error.required'))
    await act(async () => {
      setInput(name, 'CI token')
      const upload = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[role=checkbox]')).find((input) => input.textContent === t('imgbed.token.scope_upload'))
      upload!.click()
    })
    await submitDialog(dialog)
    expect(dialog.textContent).toContain(t('imgbed.error.scope_required'))
    const list = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[role=checkbox]')).find((input) => input.textContent === t('imgbed.token.scope_list'))!
    await act(async () => { list.click() })
    await act(async () => { setInput(dialog.querySelector('input[type=number]') as HTMLInputElement, '0') })
    await submitDialog(dialog)
    expect(dialog.textContent).toContain(t('imgbed.settings.token_expires_invalid'))
    const cancel = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === t('imgbed.common.cancel'))!
    await act(async () => { cancel.click(); open!.click() })
    await settle(() => Boolean(document.querySelector('[role=dialog]')))
    const reopened = document.querySelector('[role=dialog]') as HTMLElement
    expect(reopened.querySelector('[role=alert]')).toBeNull()
    await act(async () => { setInput(reopened.querySelector('input[type=number]') as HTMLInputElement, '7') })
    await submitDialog(reopened)
    expect(createCalls).toHaveLength(1)
    const submit = Array.from(reopened.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.textContent === t('imgbed.settings.create_token'))!
    expect(submit.disabled).toBe(true)
    await act(async () => { releaseCreate!(jsonResponse({ token: 'created-token' })) })
    expect(rendered.container.textContent).toContain('created-token')
  })
})
