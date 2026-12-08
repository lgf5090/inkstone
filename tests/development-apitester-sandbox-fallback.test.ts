// @vitest-environment node
// The main-thread fallback: without a `Worker` the sandbox runs the script inline, and both public
// entry points still answer with the same result shape the Worker path produces.
import { describe, expect, it } from 'vitest'
import { runPreScript, runTests } from '../src/client/features/development/api-tester/lib/script-sandbox'
import type { ScriptContext } from '../src/shared/development/api-tester/types'

function context(): ScriptContext {
  return {
    environment: { base: 'https://api.example.com' },
    variables: { base: 'https://api.example.com' },
    request: { method: 'GET', url: 'https://api.example.com/users', headers: [], params: [], body: '' },
    dynamic: { timestamp: 1, uuid: 'u', iso: '1970-01-01T00:00:00.000Z' },
  }
}

describe('API Tester script sandbox without a Worker', () => {
  it('runs a pre-script inline and returns its mutations', async () => {
    const result = await runPreScript('pm.variables.set("token", "abc"); console.log("inline");', context())
    expect(result.error).toBeUndefined()
    expect(result.variables.token).toBe('abc')
    expect(result.logs).toHaveLength(1)
  })

  it('runs tests inline and reports pass and fail', async () => {
    const ctx = context()
    ctx.response = {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}',
      durationMs: 1,
      sizeBytes: 11,
    }
    const result = await runTests(
      `pm.test('ok', () => pm.expect(pm.response.json().ok).to.be.ok()); pm.test('bad', () => pm.expect(1).to.equal(2));`,
      ctx,
    )
    expect(result.results.map((test) => test.passed)).toEqual([true, false])
    expect(result.error).toBeUndefined()
  })

  it('turns a throwing script into an error result instead of a rejection', async () => {
    const result = await runPreScript('throw new Error("boom")', context())
    expect(result.error).toContain('boom')
  })

  it('short-circuits an empty script without touching the sandbox', async () => {
    const result = await runTests('   ', context())
    expect(result.results).toEqual([])
    expect(result.error).toBeUndefined()
  })
})
