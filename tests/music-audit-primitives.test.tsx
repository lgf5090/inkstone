// @vitest-environment jsdom
import { act, createElement, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { Input } from '../src/client/components/form'

let rendered: RenderedElement | null = null

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
})

describe('shared Input clear action', () => {
  it('renders the clear button inside the configured wrapper and calls onClear', async () => {
    const onClear = vi.fn()
    function Controlled(): ReturnType<typeof createElement> {
      const [value, setValue] = useState('query')
      return createElement(Input, {
        value,
        leading: createElement('span', null, 's'),
        onChange: (event: { target: { value: string } }) => setValue(event.target.value),
        onClear: () => { onClear(); setValue('') },
        clearLabel: 'Clear search',
        wrapperClassName: 'w-full sm:max-w-[280px]',
      })
    }
    rendered = renderElement(createElement(Controlled))
    const wrapper = rendered.container.firstElementChild as HTMLElement
    expect(wrapper.className).toContain('sm:max-w-[280px]')
    const clear = wrapper.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')
    expect(clear).not.toBeNull()
    await act(async () => { clear!.click() })
    expect(onClear).toHaveBeenCalledOnce()
    expect(wrapper.querySelector('input')?.value).toBe('')
    expect(wrapper.querySelector('button[aria-label="Clear search"]')).toBeNull()
  })
})
