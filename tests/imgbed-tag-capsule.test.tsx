// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { TagCapsule, tagTone } from '../src/client/features/imgbed/library/tag-capsule'

let rendered: RenderedElement | null = null
beforeAll(async () => { await initI18n() }, 30_000)
afterEach(() => { rendered?.unmount(); rendered = null; vi.unstubAllGlobals() })

describe('imgbed tag capsules', () => {
  it('keeps text and assigns a stable tone', () => {
    installTestGlobals()
    expect(tagTone('travel')).toBe(tagTone('travel'))
    rendered = renderElement(createElement(TagCapsule, { tag: 'travel' }))
    expect(rendered.container.textContent).toBe('#travel')
    expect(rendered.container.querySelector('span')?.className).toContain('--chart-')
  })

  it('supports keyboard-accessible filtering', () => {
    installTestGlobals()
    const onClick = vi.fn()
    rendered = renderElement(createElement(TagCapsule, { tag: 'travel', onClick, selected: true }))
    const button = rendered.container.querySelector('button')
    expect(button).not.toBeNull()
    expect(button!.type).toBe('button')
    expect(button!.getAttribute('aria-label')).toBe('travel')
    expect(button!.getAttribute('aria-pressed')).toBe('true')
    button!.focus()
    expect(document.activeElement).toBe(button)
    act(() => { button!.click() })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('uses a validated custom color and keeps the stable fallback for invalid values', () => {
    installTestGlobals()
    rendered = renderElement(createElement(TagCapsule, { tag: 'travel', color: '#2563EB' }))
    const custom = rendered.container.querySelector('span')!
    expect(custom.textContent).toBe('#travel')
    expect(custom.getAttribute('style')).toContain('--tag-color: #2563eb')
    expect(custom.className).toContain('var(--tag-color)')
    rendered.unmount()
    rendered = renderElement(createElement(TagCapsule, { tag: 'travel', color: 'red' }))
    expect(rendered.container.querySelector('span')?.className).toContain('--chart-')
  })
})
