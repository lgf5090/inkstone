// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { CategoryRow } from '../src/client/features/nav/nav-app-support'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

let rendered: RenderedElement | null = null

beforeAll(async () => {
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
})

describe('navigation sidebar category row layout', () => {
  it('anchors the row content to the start and lets the label fill the button', () => {
    rendered = renderElement(<CategoryRow label="Alpha" icon="folder" count={3} active={false} locked={false} onSelect={() => {}} />)
    const button = rendered.container.querySelector('button')!
    expect(button.className).toContain('justify-start')
    expect(button.className).toContain('[&>span]:w-full')
    const label = [...button.querySelectorAll('span')].find((node) => node.textContent === 'Alpha')
    expect(label?.className).toContain('flex-1')
    expect(label?.className).toContain('truncate')
  })

  it('keeps the arrow slot on rows without children so every icon shares one start line', () => {
    rendered = renderElement(<CategoryRow label="Alpha" icon="folder" count={1} active={false} locked={false} onSelect={() => {}} />)
    const slot = rendered.container.querySelector('button')!.previousElementSibling as HTMLElement | null
    expect(slot?.className).toContain('size-[var(--nav-category-arrow-slot)]')
    expect(slot?.textContent).toBe('')
  })

  it('names the expand control after its category instead of the sidebar', () => {
    rendered = renderElement(<CategoryRow label="Alpha" icon="folder" count={2} active={false} locked={false} hasChildren expanded={false} onSelect={() => {}} onToggle={() => {}} />)
    const toggle = rendered.container.querySelector('button[aria-expanded]')!
    expect(toggle.getAttribute('aria-label')).toBe(t('nav.category.expand_named', { name: 'Alpha' }))
  })

  it('drops the arrow slot for indented child rows', () => {
    rendered = renderElement(<CategoryRow label="Child" icon="star" count={1} active={false} locked={false} small onSelect={() => {}} />)
    const button = rendered.container.querySelector('button')!
    expect(button.previousElementSibling).toBeNull()
    expect(button.className).toContain('pl-2')
  })
})