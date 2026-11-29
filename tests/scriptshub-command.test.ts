import { describe, expect, it } from 'vitest'
import { scriptInstallCommand, shellQuote } from '../src/shared/scriptshub/command'

describe('published script commands', () => {
  it('quotes shell metacharacters in file names', () => {
    const command = scriptInstallCommand({
      origin: 'https://inkstone.test',
      path: 'tools/script.sh',
      fileName: 'x;id;#.py',
      language: 'python',
    })
    expect(command).toContain("-o 'x;id;#.py'")
    expect(command).not.toContain('-o x;id;#.py')
  })

  it('uses a header for token-gated scripts instead of exposing the token in the URL', () => {
    const command = scriptInstallCommand({
      origin: 'https://inkstone.test',
      path: 'tools/private.sh',
      fileName: 'private.sh',
      language: 'shell',
      token: 'abc123',
    })
    expect(command).toContain("-H 'X-Scriptshub-Token: abc123'")
    expect(command).not.toContain('?token=')
  })

  it('quotes single quotes without changing the value', () => {
    expect(shellQuote("a'b")).toBe(`'a'\\''b'`)
  })
})
