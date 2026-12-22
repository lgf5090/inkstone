// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(path.join('src', 'client', 'styles', 'rss.css'), 'utf8')
const reader = fs.readFileSync(path.join('src', 'client', 'features', 'rss', 'RssReader.tsx'), 'utf8')
const rail = fs.readFileSync(path.join('src', 'client', 'features', 'rss', 'RssChannelRail.tsx'), 'utf8')
const overlay = fs.readFileSync(path.join('src', 'client', 'components', 'overlay-tooltip.tsx'), 'utf8')
const listParts = fs.readFileSync(path.join('src', 'client', 'features', 'rss', 'RssListParts.tsx'), 'utf8')
const sourceHealth = fs.readFileSync(path.join('src', 'client', 'features', 'rss', 'SourceHealth.tsx'), 'utf8')
const app = fs.readFileSync(path.join('src', 'client', 'features', 'rss', 'RssApp.tsx'), 'utf8')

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

describe('RSS responsive layout contract', () => {
  it('keeps the reader footer to two scrollable rows and respects the safe area', () => {
    expect(reader).toContain('@container rss-reader')
    expect(reader).toContain('rss-reader-footer-primary')
    expect(reader).toContain('rss-reader-footer-secondary')
    expect(rule('.rss-reader-footer')).toContain('env(safe-area-inset-bottom, 0px)')
    expect(css).toContain('@container (max-width: 560px)')
    expect(css).toContain('flex-direction: column')
    expect(css).toContain('overflow-x: auto')
  })

  it('keeps bulk actions in flow instead of covering the final article row', () => {
    expect(listParts).toContain('role="toolbar" aria-label={t(\'rss.bulk_actions\')}')
    expect(listParts).toContain('mx-2 mb-2 flex shrink-0')
    expect(listParts).not.toContain('absolute inset-x-2 bottom-2')
  })

  it('contains and exposes the source health table to horizontal scrolling', () => {
    expect(sourceHealth).toContain('role="region"')
    expect(sourceHealth).toContain('aria-label={t(\'rss.health\')}')
    expect(sourceHealth).toContain('tabIndex={0}')
    expect(sourceHealth).toContain('overflow-auto')
    expect(sourceHealth).toContain('min-w-[640px]')
  })

  it('hides the list when the assistant dock would leave the reader too narrow', () => {
    expect(app).toContain('const MIN_READER_WIDTH = 480')
    expect(app).toContain('listHiddenForDock')
    expect(app).toContain('!focus && !listHiddenForDock')
    expect(app).toContain('forceBack={listHiddenForDock}')
  })

  it('reinforces active filters and open rows with more than color', () => {
    expect(rule(".rss-tap-target [role='radio'][aria-checked='true']")).toContain('font-weight: 600')
    expect(rule(".rss-tap-target [role='radio'][aria-checked='false']")).toContain('font-weight: 400')
    expect(listParts).toContain('ring-1 ring-inset ring-[var(--accent)]')
  })

  it('reads the truncation threshold from the shared RSS limit', () => {
    expect(reader).not.toContain('99_000')
    expect(reader).toContain('entry.content.length >= RSS_LIMITS.contentChars')
  })

  it('treats the tablet rail as a modal overlay with scrim, Escape and focus return', () => {
    expect(app).toContain("role={railOverlay ? 'dialog' : undefined}")
    expect(app).toContain("aria-modal={railOverlay ? true : undefined}")
    expect(app).toContain('bg-[var(--scrim)]')
    expect(app).toContain("event.key !== 'Escape'")
    expect(app).toContain('railTriggerRef.current?.focus()')
  })
})
