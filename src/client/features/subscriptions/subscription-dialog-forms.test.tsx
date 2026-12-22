// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubscriptionDetail } from '@shared/subscriptions/model'
import { initI18n } from '../../lib/i18n'
import { installTestGlobals } from '../../lib/test-render'
import { PaymentDialog } from './PaymentDialog'
import { RenewDialog } from './RenewDialog'

let root: Root
let host: HTMLElement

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
})

function submitControl(): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>('button[type="submit"]')
  expect(button, 'no submit button is rendered').toBeTruthy()
  return button!
}

async function submitForm(form: HTMLFormElement): Promise<void> {
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
}

describe('subscription dialogs use forms', () => {
  it('submits a payment correction from its form', async () => {
    const onSubmit = vi.fn(async () => true)
    await act(async () => {
      root.render(createElement(PaymentDialog, {
        payment: null,
        refund: true,
        timezone: 'Asia/Shanghai',
        saving: false,
        onClose: () => {},
        onSubmit,
      }))
    })
    const button = submitControl()
    const form = document.getElementById(button.getAttribute('form') ?? '') as HTMLFormElement | null
    expect(form?.tagName).toBe('FORM')
    await submitForm(form!)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ amount: 0, currency: 'CNY' }))
  })

  it('submits a renewal from its form', async () => {
    const onSubmit = vi.fn(async () => true)
    const detail = {
      item: {
        name: 'Netflix', amount: 60, currency: 'CNY', expiryDate: '2026-12-31T00:00:00.000Z',
        periodValue: 1, periodUnit: 'month', subscriptionMode: 'cycle', useLunar: false,
      },
      payments: [],
      rules: [],
    } as unknown as SubscriptionDetail
    await act(async () => {
      root.render(createElement(RenewDialog, {
        open: true,
        detail,
        timezone: 'Asia/Shanghai',
        saving: false,
        onClose: () => {},
        onSubmit,
      }))
    })
    const button = submitControl()
    const form = document.getElementById(button.getAttribute('form') ?? '') as HTMLFormElement | null
    expect(form?.tagName).toBe('FORM')
    await submitForm(form!)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ amount: 60, periodMultiplier: 1 }))
  })
})