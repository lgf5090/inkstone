// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(path.join('src', 'client', 'styles', 'rss.css'), 'utf8')
const reader = fs.readFileSync(path.join('src', 'client', 'features', 'rss', 'RssReader.tsx'), 'utf8')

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
})
