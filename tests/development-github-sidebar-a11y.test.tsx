// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement } from '../src/client/lib/test-render'
import { TagTreeList } from '../src/client/features/development/github/components/TagSidebarParts'

beforeEach(async () => {
  await initI18n()
})

describe('GitHub tag tree accessibility', () => {
  it('announces the current view and names the expand control after its node', () => {
    const view = renderElement(
      <TagTreeList
        tags={[
          { id: 'parent', name: 'Parent', color: '#64748b', parentId: null, sortOrder: 0, createdAt: 1, updatedAt: 1 },
          { id: 'child', name: 'Child', color: '#64748b', parentId: 'parent', sortOrder: 0, createdAt: 1, updatedAt: 1 },
        ]}
        items={[]}
        selectedView="tag:parent"
        onSelect={() => undefined}
        expanded={new Set()}
        onToggleExpand={() => undefined}
        emptyAction={() => undefined}
      />,
    )
    const parent = Array.from(view.container.querySelectorAll('button')).find((button) => button.textContent?.includes('Parent'))
    expect(parent?.getAttribute('aria-current')).toBe('page')
    const expand = view.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('development.github.common.expand_named', { name: 'Parent' })}"]`)
    expect(expand).toBeTruthy()
    act(() => expand!.click())
    view.unmount()
  })
})
