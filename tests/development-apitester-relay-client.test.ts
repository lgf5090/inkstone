// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { buildResolvedRequest, tryParseJson } from '../src/client/features/development/api-tester/lib/relay-client'
import { formatBytes } from '../src/client/lib/time'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { followedRedirectMethod } from '../src/shared/development/api-tester/redirect'
import type { HttpRequestConfig } from '../src/shared/development/api-tester/types'

function config(patch: Partial<HttpRequestConfig> = {}): HttpRequestConfig {
  return { ...defaultRequest(), ...patch }
}

describe('API Tester relay request builder', () => {
  it('applies variables, query params, duplicate headers and bearer auth', () => {
    const request = config({
      url: '{{base}}/users?q={{term}}',
      headers: [
        { id: '1', key: 'X-Trace', value: '{{trace}}', enabled: true },
        { id: '2', key: 'x-trace', value: 'override', enabled: true },
        { id: '3', key: 'Off', value: 'no', enabled: false },
      ],
      params: [{ id: '4', key: 'q', value: '{{term}}', enabled: true }],
      auth: { ...defaultRequest().auth, type: 'bearer', token: '{{token}}' },
    })
    const resolved = buildResolvedRequest(request, [
      { key: 'base', value: 'https://api.example.com' },
      { key: 'trace', value: 't1' },
      { key: 'term', value: 'hello world' },
      { key: 'token', value: 'secret' },
    ], 'rest')
    // The row the URL already carries is not sent a second time, and the resolved space is encoded.
    expect(resolved.url).toBe('https://api.example.com/users?q=hello%20world')
    expect(resolved.headers).toEqual([
      { key: 'x-trace', value: 'override' },
      { key: 'Authorization', value: 'Bearer secret' },
    ])
    expect(resolved.method).toBe('GET')
  })

  it('does not send a table row the URL no longer carries', () => {
    const resolved = buildResolvedRequest(
      config({
        url: 'https://api.example.com/users',
        params: [{ id: '1', key: 'q', value: '{{term}}', enabled: true }],
      }),
      [{ key: 'term', value: 'hello world' }],
      'rest',
    )
    // The URL owns the query, so a row it does not carry is off rather than a second copy of one.
    expect(resolved.url).toBe('https://api.example.com/users')
  })

  it('adds Accept: text/event-stream for the stream toggle and replaces a non-SSE Accept', () => {
    const auto = buildResolvedRequest(config({ stream: true }), [], 'rest')
    expect(auto.headers.filter((header) => header.key.toLowerCase() === 'accept')).toEqual([
      { key: 'Accept', value: 'text/event-stream' },
    ])

    const manual = buildResolvedRequest(config({ stream: true, headers: [{ id: '1', key: 'Accept', value: 'application/json', enabled: true }] }), [], 'rest')
    expect(manual.headers.filter((header) => header.key.toLowerCase() === 'accept')).toEqual([
      { key: 'Accept', value: 'text/event-stream' },
    ])

    const existing = buildResolvedRequest(config({ stream: true, headers: [{ id: '1', key: 'accept', value: 'text/event-stream', enabled: true }] }), [], 'rest')
    expect(existing.headers.filter((header) => header.key.toLowerCase() === 'accept')).toEqual([
      { key: 'accept', value: 'text/event-stream' },
    ])
  })

  it('leaves a query the reader typed byte for byte', () => {
    const resolved = buildResolvedRequest(
      config({ url: 'https://api.example.com/users?a=1,2&b=c+d&e=%2F' }),
      [],
      'rest',
    )
    expect(resolved.url).toBe('https://api.example.com/users?a=1,2&b=c+d&e=%2F')
  })

  it('refuses invalid GraphQL variables instead of sending null', () => {
    const request = config({ url: 'https://api.example.com/graphql', graphqlQuery: 'query { me }', graphqlVariables: '{ not json' })
    expect(() => buildResolvedRequest(request, [], 'graphql')).toThrowError(
      expect.objectContaining({ code: 'graphql_variables' }),
    )

    const valid = buildResolvedRequest(
      config({ url: 'https://api.example.com/graphql', graphqlQuery: 'query { me }', graphqlVariables: '{"id":1}' }),
      [],
      'graphql',
    )
    expect(valid.body).toContain('"variables": {')
    expect(valid.body).toContain('"id": 1')
  })

  it('adds the API key to a query without re-encoding it', () => {
    const resolved = buildResolvedRequest(
      config({
        url: 'https://api.example.com/users?a=1,2',
        auth: { ...defaultRequest().auth, type: 'apikey-query', keyName: 'api key', keyValue: 'v&w' },
      }),
      [],
      'rest',
    )
    expect(resolved.url).toBe('https://api.example.com/users?a=1,2&api%20key=v%26w')
  })

  it('builds a GraphQL POST body and content type', () => {
    const request = config({ graphqlQuery: 'query { me }', graphqlVariables: '{"id":1}', auth: defaultRequest().auth })
    const resolved = buildResolvedRequest(request, [], 'graphql')
    expect(resolved.method).toBe('POST')
    expect(resolved.headers).toContainEqual({ key: 'Content-Type', value: 'application/json' })
    expect(JSON.parse(resolved.body ?? '{}')).toEqual({ query: 'query { me }', variables: { id: 1 } })
  })

  it('names the GraphQL operation only when the reader asked for one', () => {
    const plain = buildResolvedRequest(config({ graphqlQuery: 'query A { a } query B { b }' }), [], 'graphql')
    expect(JSON.parse(plain.body ?? '{}')).not.toHaveProperty('operationName')

    const named = buildResolvedRequest(
      config({ graphqlQuery: 'query A { a } query B { b }', graphqlOperationName: ' B ' }),
      [],
      'graphql',
    )
    expect(JSON.parse(named.body ?? '{}')).toMatchObject({ operationName: 'B' })
  })

  it('encodes urlencoded bodies, builds multipart fields and carries binary file ids', () => {
    const form = buildResolvedRequest(
      config({
        method: 'POST',
        bodyType: 'form-urlencoded',
        formFields: [{ id: '1', key: 'a b', value: 'c&d', enabled: true }],
      }),
      [],
      'rest',
    )
    expect(form.body).toBe('a%20b=c%26d')
    expect(form.headers).toContainEqual({ key: 'Content-Type', value: 'application/x-www-form-urlencoded' })

    const multipart = buildResolvedRequest(
      config({
        method: 'POST',
        bodyType: 'form-data',
        formFields: [
          { id: '2', key: 'name', value: '{{user}}', enabled: true },
          { id: '3', key: 'avatar', value: '', enabled: true, isFile: true, fileId: 'file-2', fileName: 'a.png', fileType: 'image/png' },
        ],
      }),
      [{ key: 'user', value: 'ink' }],
      'rest',
    )
    expect(multipart.multipart).toEqual([
      { key: 'name', value: 'ink' },
      { key: 'avatar', value: '', isFile: true, fileId: 'file-2', fileName: 'a.png', contentType: 'image/png' },
    ])
    expect(multipart.body).toBeNull()
    expect(multipart.headers.some((header) => header.key.toLowerCase() === 'content-type')).toBe(false)

    const binary = buildResolvedRequest(
      config({ method: 'POST', bodyType: 'binary', bodyFileId: 'file-1', bodyFileName: 'a.bin' }),
      [],
      'rest',
    )
    expect(binary.bodyFileId).toBe('file-1')
    expect(binary.body).toBeNull()

    // The relay refuses a body on GET or HEAD, so a configured one is dropped rather than failing.
    const getWithBody = buildResolvedRequest(
      config({ method: 'GET', bodyType: 'binary', bodyFileId: 'file-1' }),
      [],
      'rest',
    )
    expect(getWithBody.bodyFileId).toBeUndefined()
    expect(getWithBody.body).toBeNull()
  })

  it('formats sizes and parses JSON safely', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB')
    expect(tryParseJson('{"a":1}')).toEqual({ a: 1 })
    expect(tryParseJson('no')).toBeNull()
  })
})

describe('API Tester redirect follow', () => {
  it('turns a redirected POST into GET only where browsers do', () => {
    expect(followedRedirectMethod('POST', 301)).toBe('GET')
    expect(followedRedirectMethod('POST', 302)).toBe('GET')
    expect(followedRedirectMethod('PUT', 302)).toBe('PUT')
    expect(followedRedirectMethod('PUT', 303)).toBe('GET')
    expect(followedRedirectMethod('POST', 307)).toBe('POST')
    expect(followedRedirectMethod('POST', 308)).toBe('POST')
  })
})
