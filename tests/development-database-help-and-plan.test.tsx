// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

vi.mock('../src/client/features/development/database/SvgFlow', () => ({
  SvgFlow: () => <div data-testid="svg-flow" />,
}))

import { ExplainPlanView } from '../src/client/features/development/database/ExplainPlanView'
import { ShortcutHelpDialog } from '../src/client/features/development/database/ShortcutHelpDialog'
import { STUDIO_SHORTCUT_GROUPS } from '../src/client/features/development/database/shortcuts'

let rendered: RenderedElement | null = null

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 4; index += 1) await Promise.resolve()
  })
}

beforeEach(async () => {
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
})

describe('studio shortcut help', () => {
  it('lists every documented shortcut with its keys', async () => {
    rendered = renderElement(<ShortcutHelpDialog open onClose={() => undefined} />)
    await settle()
    expect(document.body.textContent).toContain(t('development.database.shortcuts.title'))
    for (const group of STUDIO_SHORTCUT_GROUPS) {
      expect(document.body.textContent).toContain(t(group.labelKey))
      for (const item of group.items) {
        expect(document.body.textContent).toContain(t(item.labelKey))
      }
    }
    expect(document.querySelectorAll('kbd').length).toBeGreaterThanOrEqual(STUDIO_SHORTCUT_GROUPS.length)
  })
})

describe('explain plan view', () => {
  it('switches to the tree list with indentation and cost markers', async () => {
    rendered = renderElement(
      <ExplainPlanView
        rows={[
          { id: 0, parent: 0, notused: 0, detail: 'SCAN users' },
          { id: 1, parent: 0, notused: 0, detail: 'SEARCH orders USING INDEX idx' },
        ]}
      />,
    )
    await settle()
    expect(document.querySelector('[data-testid="svg-flow"]')).toBeTruthy()
    const treeButton = [...document.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === t('development.database.explain.view_tree'))
    expect(treeButton).toBeTruthy()
    act(() => treeButton!.click())
    await settle()
    const items = [...document.querySelectorAll('[data-plan-depth]')]
    expect(items).toHaveLength(2)
    expect(items.map((item) => item.getAttribute('data-plan-depth'))).toEqual(['0', '1'])
    expect(document.body.textContent).toContain(t('development.database.explain.cost_high'))
    expect(document.body.textContent).toContain(t('development.database.explain.cost_low'))
  })
})
