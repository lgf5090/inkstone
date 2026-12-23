// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { activeVariables, collectVarNames, resolveVariable, tagPath, variableRecord } from '../src/client/features/development/api-tester/lib/variables'
import { normalizeState } from '../src/shared/development/api-tester/state'

describe('API Tester variable interpolation', () => {
  it('replaces environment values and keeps unknown placeholders', () => {
    const variables = [
      { key: 'baseUrl', value: 'https://example.com' },
      { key: 'token', value: 'abc' },
      { key: 'off', value: 'no', enabled: false },
    ]
    expect(resolveVariable('{{baseUrl}}/users?t={{ token }}&x={{missing}}&y={{off}}', variables)).toBe(
      'https://example.com/users?t=abc&x={{missing}}&y={{off}}',
    )
  })

  it('resolves dynamic variables and collects user-defined names only', () => {
    const value = resolveVariable('{{$guid}} {{$timestamp}} {{$randomInt}} {{$randomFloat}} {{name}}', [])
    expect(value).toMatch(/^[0-9a-f-]{36} \d+ \d+ [0-9.]+ \{\{name\}\}$/)
    expect(collectVarNames('{{a}} {{$guid}} {{ b }} {{a}}')).toEqual(['a', 'b'])
  })

  it('expands the extended dynamic variable library', () => {
    const value = resolveVariable(
      '{{$randomUUID}}|{{$isoTimestamp}}|{{$randomEmail}}|{{$randomPhoneNumber}}|{{$randomIP}}|{{$randomHexColor}}|{{$randomAlphaNumeric}}',
      [],
    )
    const [uuid, iso, email, phone, ip, color, alpha] = value.split('|')
    expect(uuid).toMatch(/^[0-9a-f-]{36}$/)
    expect(Number.isNaN(Date.parse(iso!))).toBe(false)
    expect(email).toMatch(/^[a-z]+\.[a-z]+\d{2}@example\.com$/)
    expect(phone).toMatch(/^1\d{10}$/)
    expect(ip).toMatch(/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/)
    expect(color).toMatch(/^#[0-9a-f]{6}$/)
    expect(alpha).toMatch(/^[a-z0-9]{1,8}$/)
    expect(collectVarNames('{{$randomEmail}} {{$randomWords}} {{name}}')).toEqual(['name'])
  })

  it('lets the active environment override collection variables and collection override globals', () => {
    const state = normalizeState(
      {
        globalVariables: [
          { id: 'g1', key: 'base', value: 'global', enabled: true },
          { id: 'g2', key: 'keep', value: 'yes', enabled: true },
          { id: 'g3', key: 'off', value: 'no', enabled: false },
        ],
        collectionVariables: [
          { id: 'c1', key: 'base', value: 'collection', enabled: true },
          { id: 'c2', key: 'shared', value: 'collection-only', enabled: true },
        ],
        environments: [
          { id: 'e1', name: 'Prod', variables: [{ id: 'e2', key: 'base', value: 'env', enabled: true }] },
        ],
        activeEnvId: 'e1',
      },
      'ws',
    )
    expect(activeVariables(state).map(({ key, value, enabled }) => ({ key, value, enabled }))).toEqual([
      { key: 'base', value: 'env', enabled: true },
      { key: 'shared', value: 'collection-only', enabled: true },
      { key: 'keep', value: 'yes', enabled: true },
    ])
  })

  it('falls back to the stored value when the working copy is empty', () => {
    const variables = [
      { key: 'base', value: '', initialValue: 'https://stored.example.com' },
      { key: 'token', value: 'local', initialValue: 'shared' },
    ]
    expect(resolveVariable('{{base}}/users?t={{token}}', variables)).toBe('https://stored.example.com/users?t=local')
    expect(variableRecord(variables)).toEqual({ base: 'https://stored.example.com', token: 'local' })
  })

  it('matches variable names case-insensitively like Postman', () => {
    const variables = [
      { key: 'baseUrl', value: 'https://example.com' },
      { key: 'Token', value: 'abc' },
    ]
    expect(resolveVariable('{{baseurl}}/users?t={{TOKEN}}', variables)).toBe('https://example.com/users?t=abc')
    expect(collectVarNames('{{BaseUrl}} {{baseurl}}')).toEqual(['BaseUrl'])
    expect(variableRecord(variables)).toEqual({ baseUrl: 'https://example.com', Token: 'abc' })
  })

  it('keeps first variable in script lookups, matching {{var}} resolution', () => {
    const variables = [
      { key: 'region', value: 'from-data', enabled: true },
      { key: 'region', value: 'from-env', enabled: true },
    ]
    expect(resolveVariable('{{region}}', variables)).toBe('from-data')
    expect(variableRecord(variables).region).toBe('from-data')
    expect(variableRecord([{ key: 'constructor', value: 'safe', enabled: true }])).toEqual({ constructor: 'safe' })
  })

  it('normalizes the stored value and keeps it separate from the working copy', () => {
    const state = normalizeState(
      {
        environments: [{
          id: 'e1',
          name: 'Prod',
          variables: [{ id: 'v1', key: 'token', value: 'current', initialValue: 'initial', enabled: true, secret: true }],
        }],
      },
      'ws',
    )
    expect(state.environments[0]?.variables[0]).toMatchObject({
      value: 'current',
      initialValue: 'initial',
      secret: true,
    })
  })

  it('renders a tag path without looping on a malformed parent chain', () => {
    const tags = normalizeState(
      {
        tags: [
          { id: 'a', name: 'A', parentId: 'b' },
          { id: 'b', name: 'B', parentId: 'a' },
        ],
      },
      'ws',
    ).tags
    expect(tagPath(tags, 'a')).toBe('B / A')
  })
})
