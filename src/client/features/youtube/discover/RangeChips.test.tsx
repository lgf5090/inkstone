import { act } from 'react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { TIME_RANGES } from '@shared/youtube/model'
import { initI18n, t } from '../../../lib/i18n'
import { installTestGlobals, renderElement } from '../../../lib/test-render'
import { RANGE_LABELS } from '../prefs'
import { RangeChips } from './RangeChips'

beforeAll(async () => {
  installTestGlobals()
  await initI18n()
})

describe('RangeChips', () => {
  it('marks the active range and reports clicks for every range', () => {
    const onChange = vi.fn()
    const rendered = renderElement(<RangeChips value="week" onChange={onChange} />)
    const group = rendered.container.querySelector(`[role="group"][aria-label="${t('youtube.range.filter')}"]`)
    expect(group).not.toBeNull()
    const buttons = [...rendered.container.querySelectorAll('button')]
    expect(buttons).toHaveLength(TIME_RANGES.length)
    for (const range of TIME_RANGES) {
      const button = buttons.find((entry) => entry.textContent === t(RANGE_LABELS[range]))
      expect(button, range).toBeDefined()
      expect(button?.getAttribute('aria-pressed')).toBe(String(range === 'week'))
    }

    const month = buttons.find((entry) => entry.textContent === t(RANGE_LABELS.month))!
    act(() => { month.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onChange).toHaveBeenCalledWith('month')
    rendered.unmount()
  })
})