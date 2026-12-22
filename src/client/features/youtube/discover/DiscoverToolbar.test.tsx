import { act } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { YouTubeAddress } from '@shared/youtube/model'
import { initI18n, t } from '../../../lib/i18n'
import { installTestGlobals, renderElement } from '../../../lib/test-render'
import { SORT_LABELS } from '../prefs'
import { DiscoverToolbar } from './DiscoverToolbar'

function address(overrides: Partial<YouTubeAddress> = {}): YouTubeAddress {
  return { view: { kind: 'explore' }, q: '', sort: 'viewCount', range: 'week', videoId: null, ...overrides }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeAll(async () => {
  installTestGlobals()
  await initI18n()
})

describe('DiscoverToolbar', () => {
  it('submits a trimmed explore query and clears it', () => {
    const onQueryChange = vi.fn()
    const rendered = renderElement(
      <DiscoverToolbar
        address={address()}
        busy={false}
        onQueryChange={onQueryChange}
        onSortChange={() => {}}
        onCategoryChange={() => {}}
        onRefresh={() => {}}
        onOpenQuota={() => {}}
      />,
    )
    const input = rendered.container.querySelector('input')!
    setInputValue(input, '  lofi beats  ')
    act(() => {
      rendered.container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(onQueryChange).toHaveBeenLastCalledWith('lofi beats')

    const clear = rendered.container.querySelector(`button[aria-label="${t('common.clear')}"]`)
    act(() => { clear?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onQueryChange).toHaveBeenLastCalledWith('')
    expect(input.value).toBe('')
    rendered.unmount()
  })

  it('filters immediately outside explore and hides explore-only controls', () => {
    const onQueryChange = vi.fn()
    const rendered = renderElement(
      <DiscoverToolbar
        address={address({ view: { kind: 'library', filter: 'all' } })}
        busy={false}
        onQueryChange={onQueryChange}
        onSortChange={() => {}}
        onCategoryChange={() => {}}
        onRefresh={() => {}}
        onOpenQuota={() => {}}
      />,
    )
    const input = rendered.container.querySelector('input')!
    setInputValue(input, 'news')
    expect(onQueryChange).toHaveBeenLastCalledWith('news')
    expect(rendered.container.querySelector(`button[aria-label="${t('youtube.toolbar.search')}"]`)).toBeNull()
    expect(rendered.container.querySelector(`select[aria-label="${t('youtube.category.filter')}"]`)).toBeNull()
    rendered.unmount()
  })

  it('exposes category, sort, refresh and quota actions for explore', () => {
    const onSortChange = vi.fn()
    const onCategoryChange = vi.fn()
    const onRefresh = vi.fn()
    const onOpenQuota = vi.fn()
    const rendered = renderElement(
      <DiscoverToolbar
        address={address()}
        busy
        onQueryChange={() => {}}
        onSortChange={onSortChange}
        onCategoryChange={onCategoryChange}
        onRefresh={onRefresh}
        onOpenQuota={onOpenQuota}
      />,
    )
    const category = rendered.container.querySelector('select')!
    act(() => {
      category.value = '10'
      category.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onCategoryChange).toHaveBeenLastCalledWith('10')

    const refresh = rendered.container.querySelector(`button[aria-label="${t('youtube.toolbar.refresh')}"]`) as HTMLButtonElement
    expect(refresh.disabled).toBe(true)
    const quota = rendered.container.querySelector(`button[aria-label="${t('youtube.toolbar.quota')}"]`)
    act(() => { quota?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onOpenQuota).toHaveBeenCalledTimes(1)

    const sort = rendered.container.querySelector(`button[aria-haspopup="menu"]`)
    act(() => { sort?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    const date = [...document.body.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]')]
      .find((item) => item.textContent?.includes(t(SORT_LABELS.date)))
    act(() => { date?.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onSortChange).toHaveBeenCalledWith('date')
    rendered.unmount()
  })

  it('hides the category select and shows the clear button when a query is active', () => {
    const rendered = renderElement(
      <DiscoverToolbar
        address={address({ q: 'cats' })}
        busy={false}
        onQueryChange={() => {}}
        onSortChange={() => {}}
        onCategoryChange={() => {}}
        onRefresh={() => {}}
        onOpenQuota={() => {}}
      />,
    )
    expect(rendered.container.querySelector('select')).toBeNull()
    expect(rendered.container.querySelector(`button[aria-label="${t('common.clear')}"]`)).not.toBeNull()
    expect(rendered.container.querySelector('input')?.value).toBe('cats')
    rendered.unmount()
  })
})