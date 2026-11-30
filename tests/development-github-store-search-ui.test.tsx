// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement } from '../src/client/lib/test-render'
import { StoreSearchBar } from '../src/client/features/development/github/components/StoreSearchBar'

beforeEach(async () => {
  await initI18n()
})

describe('Store search keyboard submission', () => {
  it('ignores composing Enter and submits the completed value', () => {
    const onSubmit = vi.fn()
    const view = renderElement(
      <StoreSearchBar
        draft="react"
        onDraftChange={() => undefined}
        onSubmit={onSubmit}
        onClear={() => undefined}
        history={[]}
        onPickHistory={() => undefined}
        sort="stars"
        onSortChange={() => undefined}
        onOpenFilters={() => undefined}
        activeFilterCount={0}
      />,
    )
    const input = view.container.querySelector<HTMLInputElement>('input')!
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })))
    expect(onSubmit).not.toHaveBeenCalled()
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(onSubmit).toHaveBeenCalledWith('react')
    view.unmount()
  })
})
