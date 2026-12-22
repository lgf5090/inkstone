import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { initI18n, t } from '../../lib/i18n'
import { renderElement } from '../../lib/test-render'

const stats = vi.hoisted(() => ({
  value: {
    total: 9, read: 4, unread: 5, favorites: 2, later: 1,
    daily: [{ date: '2025-09-01', count: 3 }, { date: '2025-09-02', count: 4 }],
  },
}))

vi.mock('../../lib/api', () => ({
  api: { rss: { stats: vi.fn(async () => stats.value) } },
}))

import { RssStats } from './RssStats'

beforeAll(async () => { await initI18n() })

describe('RssStats', () => {
  it('labels the weekly bar chart as one image with a textual summary', async () => {
    const rendered = renderElement(createElement(RssStats))
    await act(async () => { await Promise.resolve() })
    const chart = rendered.container.querySelector('[role="img"]')
    expect(chart).not.toBeNull()
    expect(chart?.getAttribute('aria-label')).toBe(t('rss.stats.week_summary', { total: 7, detail: '09-01 3, 09-02 4' }))
    rendered.unmount()
  })
})