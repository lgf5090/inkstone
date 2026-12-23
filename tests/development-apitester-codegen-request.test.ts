// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { generateCode } from '../src/client/features/development/api-tester/lib/codegen'
import {
  MULTIPART_BOUNDARY,
  toCodegenRequest,
} from '../src/client/features/development/api-tester/lib/codegen-request'

const VARIABLES = [
  { key: 'baseUrl', value: 'https://api.example.com' },
  { key: 'token', value: 'abc' },
  { key: 'page', value: '2' },
]

describe('codegen request shaping', () => {
  it('resolves {{variables}} in the URL, headers, params and body', () => {
    const request = {
      ...defaultRequest(),
      method: 'POST' as const,
      url: '{{baseUrl}}/users?page={{page}}',
      bodyType: 'json' as const,
      body: '{"t":"{{token}}"}',
      headers: [{ id: 'h', key: 'X-Token', value: '{{token}}', enabled: true }],
      params: [{ id: 'p', key: 'page', value: '{{page}}', enabled: true }],
    }

    const shaped = toCodegenRequest(request, 'rest', VARIABLES)

    expect(shaped.url).toBe('https://api.example.com/users')
    expect(shaped.headers[0]).toMatchObject({ key: 'X-Token', value: 'abc' })
    expect(shaped.queryParams[0]).toMatchObject({ key: 'page', value: '2' })
    expect(shaped.body).toBe('{"t":"abc"}')
    const curl = generateCode('curl', shaped)
    expect(curl).not.toContain('{{')
    expect(curl).toContain('https://api.example.com/users?page=2')
    expect(curl.match(/page=2/g)).toHaveLength(1)
  })

  it('takes codegen query parameters from the URL instead of a stale params table', () => {
    const request = {
      ...defaultRequest(),
      url: 'https://api.example.com/users?from=url&keep=a%20b',
      params: [{ id: 'p', key: 'stale', value: '1', enabled: true }],
    }
    const shaped = toCodegenRequest(request, 'rest', [])
    expect(shaped.url).toBe('https://api.example.com/users')
    expect(shaped.queryParams.map((param) => [param.key, param.value])).toEqual([['from', 'url'], ['keep', 'a b']])
    expect(generateCode('curl', shaped)).toContain('from=url&keep=a%20b')
  })

  it('leaves an unknown placeholder alone rather than dropping it', () => {
    const request = { ...defaultRequest(), url: 'https://api.example.com/{{missing}}' }
    expect(toCodegenRequest(request, 'rest', VARIABLES).url).toBe('https://api.example.com/{{missing}}')
  })

  it('turns form fields into a real multipart body with a boundary', () => {
    const request = {
      ...defaultRequest(),
      method: 'POST' as const,
      bodyType: 'form-data' as const,
      formFields: [
        { id: 'a', key: 'name', value: 'Ada', enabled: true },
        { id: 'b', key: 'avatar', value: '', enabled: true, isFile: true, fileId: 'f1', fileName: 'a.png' },
      ],
    }

    const shaped = toCodegenRequest(request, 'rest', [])

    expect(shaped.bodyType).toBe('raw')
    expect(shaped.headers).toContainEqual({
      key: 'Content-Type',
      value: `multipart/form-data; boundary=${MULTIPART_BOUNDARY}`,
      enabled: true,
    })
    expect(shaped.body).toContain(`--${MULTIPART_BOUNDARY}`)
    expect(shaped.body).toContain('name="name"')
    expect(shaped.body).toContain('filename="a.png"')
    expect(shaped.body.endsWith(`--${MULTIPART_BOUNDARY}--\r\n`)).toBe(true)
    const curl = generateCode('curl', shaped)
    expect(curl).toContain("--form 'name=Ada'")
    expect(curl).toContain("--form 'avatar=@a.png'")
    expect(curl).not.toContain('multipart/form-data')
    expect(generateCode('javascript-fetch', shaped)).toContain(
      '// Attach the multipart file field(s), replacing each placeholder path with the real file: avatar <- a.png',
    )
    const python = generateCode('python-requests', shaped)
    expect(python).toContain('open("a.png", "rb")')
    expect(python).toContain('data=data, files=files')
    expect(python).not.toContain('multipart/form-data')
    const pythonNotice = generateCode('python-requests', shaped)
    expect(pythonNotice).not.toContain('Attach the multipart file field(s)')
    expect(generateCode('go-nethttp', shaped)).toContain(
      '// Attach the multipart file field(s), replacing each placeholder path with the real file: avatar <- a.png',
    )
  })

  it('leaves OAuth2 without a token unauthenticated instead of inventing an API key', () => {
    const request = { ...defaultRequest(), auth: { ...defaultRequest().auth, type: 'oauth2' as const } }
    expect(toCodegenRequest(request, 'rest', []).auth).toBeUndefined()

    const withToken = {
      ...defaultRequest(),
      auth: {
        ...defaultRequest().auth,
        type: 'oauth2' as const,
        oauth2: { ...defaultRequest().auth.oauth2!, accessToken: 'live-token' },
      },
    }
    const shape = toCodegenRequest(withToken, 'rest', [])
    expect(shape.auth).toEqual({ type: 'bearer', token: 'live-token', tokenType: 'Bearer' })

    const templated = {
      ...defaultRequest(),
      auth: {
        ...defaultRequest().auth,
        type: 'oauth2' as const,
        oauth2: { ...defaultRequest().auth.oauth2!, accessToken: '{{token}}', tokenType: 'Token' },
      },
    }
    expect(toCodegenRequest(templated, 'rest', VARIABLES).auth).toEqual({ type: 'bearer', token: 'abc', tokenType: 'Token' })
    expect(generateCode('curl', toCodegenRequest(templated, 'rest', VARIABLES))).toContain('Authorization: Token abc')
  })

  it('appends an API key query parameter once to the generated URL', () => {
    const request = {
      ...defaultRequest(),
      url: 'https://api.example.com/users?a=1#frag',
      auth: { ...defaultRequest().auth, type: 'apikey-query' as const, keyName: 'api_key', keyValue: '{{token}}' },
    }
    const curl = generateCode('curl', toCodegenRequest(request, 'rest', VARIABLES))
    expect(curl).toContain('https://api.example.com/users?a=1&api_key=abc#frag')
    expect(curl.match(/api_key=abc/g)).toHaveLength(1)
  })
})
