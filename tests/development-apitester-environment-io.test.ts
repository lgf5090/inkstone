import { describe, expect, it } from 'vitest'
import { MAX_NAME_CHARS, MAX_VARIABLES_PER_ENV } from '../src/shared/development/api-tester/limits'
import { environmentToExport, parseEnvironmentImport } from '../src/client/features/development/api-tester/lib/environment-io'

describe('environment import and export', () => {
  it('round-trips a native environment with secret flags and initial values', () => {
    const exported = environmentToExport({
      id: 'env-1',
      name: 'Staging',
      variables: [
        { id: 'v1', key: 'host', value: 'https://staging.example.com', initialValue: 'https://example.com', enabled: true },
        { id: 'v2', key: 'token', value: 'secret-value', enabled: false, secret: true },
      ],
    })
    const parsed = parseEnvironmentImport(JSON.stringify(exported))
    expect(parsed).not.toBeNull()
    expect(parsed?.name).toBe('Staging')
    expect(parsed?.variables).toMatchObject([
      { key: 'host', value: 'https://staging.example.com', initialValue: 'https://example.com', enabled: true },
      { key: 'token', value: 'secret-value', enabled: false, secret: true },
    ])
    expect(parsed?.variables[0]?.id).not.toBe(exported.variables[0]?.id)
  })

  it('accepts a Postman environment export and maps secret values and disabled rows', () => {
    const parsed = parseEnvironmentImport(JSON.stringify({
      name: 'Production',
      _postman_variable_scope: 'environment',
      values: [
        { key: 'apiKey', value: 'abc', type: 'secret', enabled: true },
        { key: 'baseUrl', value: 'https://api.example.com', type: 'default', enabled: false },
      ],
    }))
    expect(parsed?.name).toBe('Production')
    expect(parsed?.variables).toMatchObject([
      { key: 'apiKey', value: 'abc', enabled: true, secret: true },
      { key: 'baseUrl', value: 'https://api.example.com', enabled: false },
    ])
    expect(parsed?.variables[1]?.secret).toBeUndefined()
  })

  it('rejects unrelated documents and caps oversized imports', () => {
    expect(parseEnvironmentImport('{')).toBeNull()
    expect(parseEnvironmentImport(JSON.stringify({ hello: 'world' }))).toBeNull()
    expect(parseEnvironmentImport(JSON.stringify({
      type: 'inkstone-environment',
      name: 'x'.repeat(MAX_NAME_CHARS + 10),
      variables: Array.from({ length: MAX_VARIABLES_PER_ENV + 5 }, (_, index) => ({
        key: `K${index}`,
        value: 'v',
        enabled: true,
      })),
    }))?.variables).toHaveLength(MAX_VARIABLES_PER_ENV)
  })
})