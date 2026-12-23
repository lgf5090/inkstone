// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { attemptPassed, buildJunitXml, parseCsvRows, parseDataRows, type RunnerAttempt } from '../src/client/features/development/api-tester/lib/runner-data'

describe('runner data files', () => {
  it('strips a BOM and keeps quoted commas, quotes and newlines inside a cell', () => {
    const csv = '\uFEFFname,note\r\nAda,"hello, ""world"""\r\nGrace,"line one\nline two"\r\n'
    const parsed = parseDataRows(csv)
    expect(parsed.error).toBeNull()
    expect(parsed.rows).toEqual([
      { name: 'Ada', note: 'hello, "world"' },
      { name: 'Grace', note: 'line one\nline two' },
    ])
  })

  it('preserves whitespace inside quoted cells while trimming unquoted ones', () => {
    expect(parseCsvRows('a, b ," c "\n1, 2 ," 3 "')).toEqual([
      ['a', 'b', ' c '],
      ['1', '2', ' 3 '],
    ])
  })

  it('rejects a header-only CSV and non-array JSON', () => {
    expect(parseDataRows('name,id\n').error).toBe('csv')
    expect(parseDataRows('{"name":"Ada"}').error).toBe('json')
    expect(parseDataRows('\uFEFF[{"name":"Ada","tags":["a"]}]').rows).toEqual([{ name: 'Ada', tags: '["a"]' }])
  })
})

describe('JUnit XML report', () => {
  it('marks failed requests and escapes XML special characters', () => {
    const attempts: RunnerAttempt[] = [
      { nodeId: 'a', name: 'list <users> & "friends"', method: 'GET', iteration: 1, attempt: 1, status: 200, durationMs: 120, tests: { results: [{ name: 'ok', passed: true }] } },
      { nodeId: 'b', name: 'create', method: 'POST', iteration: 1, attempt: 2, status: 500, durationMs: 50, error: 'server <down>' },
    ]
    expect(attemptPassed(attempts[0]!)).toBe(true)
    expect(attemptPassed(attempts[1]!)).toBe(false)
    const xml = buildJunitXml('folder & co', attempts)
    expect(xml).toContain('<testsuites tests="2" failures="1">')
    expect(xml).toContain('name="folder &amp; co"')
    expect(xml).toContain('name="GET list &lt;users&gt; &amp; &quot;friends&quot; [1]"')
    expect(xml).toContain('name="POST create [1] #2"')
    expect(xml).toContain('<failure message="server &lt;down&gt;">server &lt;down&gt;</failure>')
  })

  it('uses failing test details or the HTTP status when no error string exists', () => {
    const failingTest: RunnerAttempt = {
      nodeId: 'c', name: 'probe', iteration: 2, status: 200, durationMs: 10,
      tests: { results: [{ name: 'status', passed: false, error: 'Expected 200' }] },
    }
    expect(buildJunitXml(null, [failingTest])).toContain('<failure message="status: Expected 200">')
    const failedStatus: RunnerAttempt = { nodeId: 'd', name: 'probe', iteration: 1, status: 404, durationMs: 10 }
    expect(buildJunitXml(null, [failedStatus])).toContain('<failure message="HTTP 404">')
  })
})