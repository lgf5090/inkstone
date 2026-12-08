// @vitest-environment node
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const DIR = 'src/worker/development/api-tester'
const ROUTE = 'src/worker/routes/development-api-tester.ts'

/**
 * A raw `Error` handed to `console.warn` puts its message — which for a fetch or a D1 failure carries
 * the URL, a token or the statement — straight into the log. `errorLogContext` is the project's own
 * scrubber for that, so the rule is that no file in this module bypasses it.
 */
describe('worker logging', () => {
  it('never passes a raw error to the console', () => {
    const files = [...readdirSync(DIR).filter((name) => name.endsWith('.ts')).map((name) => `${DIR}/${name}`), ROUTE]
    const offenders: string[] = []
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, index) => {
        if (!/console\.(warn|error|log)\(/.test(line)) return
        // The scrubber takes the error as its own argument, so a bare identifier after the label is
        // exactly the shape this rule forbids.
        if (/console\.\w+\([^)]*,\s*(?:error|caught|failure|cleanupError|reason)\s*\)/.test(line)) {
          offenders.push(`${file}:${index + 1} ${line.trim()}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })

  it('routes every failure log through the scrubber', () => {
    const files = [...readdirSync(DIR).filter((name) => name.endsWith('.ts')).map((name) => `${DIR}/${name}`), ROUTE]
    for (const file of files) {
      const source = readFileSync(file, 'utf8')
      const logged = source.match(/console\.warn\([^)]*\b(?:error|cleanupError|caught)\b[^)]*\)/g) ?? []
      for (const call of logged) {
        expect(call, `${file} logs an error without scrubbing it`).toContain('errorLogContext(')
      }
    }
  })
})
