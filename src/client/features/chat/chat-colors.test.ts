// @vitest-environment node
/**
 * The chat surfaces draw with tokens and the accent palette, never with a colour of their own.
 *
 * A literal hex in a component is a colour that does not follow the reader's accent or the dark theme, and
 * it is invisible to every stylelint rule because it lives in TypeScript rather than CSS. The stats charts
 * were the one place that carried them, as fallbacks for palette entries that the generator actually always
 * fills; with the palette typed as non-empty those fallbacks are gone, and this keeps them out.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { chartPalette } from '../../lib/markdown/chart/accent'

const CHAT_DIR = resolve(process.cwd(), 'src/client/features/chat')
const HEX_COLOR = /#[0-9a-fA-F]{6}\b/

function productionSources(): string[] {
  return readdirSync(CHAT_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
    .map((entry) => entry.name)
}

describe('chat surface colours', () => {
  it('keeps hex colour literals out of every chat source file', () => {
    const offenders = productionSources().filter((file) => HEX_COLOR.test(readFileSync(join(CHAT_DIR, file), 'utf8')))
    expect(offenders, 'a chat surface carries its own hex colour instead of a token or the accent palette').toEqual([])
  })

  it('generates enough accent series for the chart slots the stats panels index', () => {
    expect(chartPalette(false).length).toBeGreaterThanOrEqual(5)
    expect(chartPalette(true).length).toBeGreaterThanOrEqual(5)
  })
})