// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(path.join('src', 'client', 'styles', 'rss.css'), 'utf8')
const reader = fs.readFileSync(path.join('src', 'client', 'features', 'rss', 'RssReader.tsx'), 'utf8')
const rail = fs.readFileSync(path.join('src', 'client', 'features', 'rss', 'RssChannelRail.tsx'), 'utf8')
const overlay = fs.readFileSync(path.join('src', 'client', 'components', 'overlay.tsx'), 'utf8')

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`)
  expect(start, `${selector} is declared`).toBeGreaterThanOrEqual(0)
  const end = css.indexOf('}', start)
  return css.slice(start, end + 1)
}

describe('RSS typography contract', () => {
  it('uses lining, tabular figures only inside RSS prose', () => {
    expect(rule('.rss-prose')).toContain('font-variant-numeric: lining-nums tabular-nums')
  })

  it('keeps the article title sizing in the RSS layer instead of losing the prose cascade', () => {
    const title = rule('.rss-prose > h1:first-child')
    expect(title).toContain('--heading-1-size: 1.45em')
    expect(title).toContain('--heading-line: 1.35')
    expect(title).toContain('font-weight: 600')
    expect(title).toContain('letter-spacing: 0')
    expect(reader).toContain('<h1 className="mb-1 text-[var(--text-primary)]">')
    expect(reader).not.toContain('text-[1.45em]')
  })

  it('keeps coarse-pointer RSS targets on the shared 44px token', () => {
    expect(css).toContain('@media (pointer: coarse)')
    expect(css).toContain('.rss-tap-target button')
    expect(css).toContain('min-width: var(--tap-target)')
    expect(css).toContain('min-height: var(--tap-target)')
  })

  it('groups reader actions and links tooltip descriptions to their triggers', () => {
    expect(reader).toContain('role="toolbar"')
    expect(reader).toContain("aria-label={t('rss.toolbar_actions')}")
    expect(reader).toContain("aria-label={t('rss.toolbar_reading')}")
    expect(reader).toContain("aria-label={t('rss.toolbar_save')}")
    expect(reader).toContain("aria-label={t('rss.toolbar_view')}")
    expect(overlay).toContain("'aria-describedby': describedBy")
    expect(overlay).toContain('id={tooltipId}')
  })

  it('uses the shared roving tab stop for the subscription tree', () => {
    expect(rail).toContain('useTreeRovingTabIndex')
    expect(rail).toContain('ref={rovingTreeRef}')
  })
})
