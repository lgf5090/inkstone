// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { installTestGlobals } from '../src/client/lib/test-render'
import { notifyActionResult } from '../src/client/features/development/certhub/certhub-app-support'
import { useUi } from '../src/client/store/ui'

beforeEach(async () => {
  installTestGlobals()
  localStorage.clear()
  await initI18n()
  useUi.setState({ toasts: [] })
})

afterEach(() => vi.restoreAllMocks())

describe('action result toasts', () => {
  it('reports a successful deletion without requiring an order payload', () => {
    notifyActionResult({ deleted: true, orderId: 'order-1' })
    const toast = useUi.getState().toasts.at(-1)
    expect(toast?.title).toBe(t('development.certhub.cert.action_done'))
    expect(toast?.tone).toBe('success')
  })
})