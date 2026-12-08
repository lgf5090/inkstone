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
      url: '{{baseUrl}}/users',
      bodyType: 'json' as const,
      body: '{"t":"{{token}}"}',
      headers: [{ id: 'h', key: 'X-Token', value: '{{token}}', enabled: true }],
      params: [{ id: 'p', key: 'page', value: '{{page}}', enabled: true }],
    }

    const shaped = toCodegenRequest(request, 'rest', VARIABLES)

    expect(shaped.url).toBe('https://api.example.com/users')
    expect(shaped.headers[0]).toMatchObject({ key: 'X-Token', value: 'abc' })
    expect(shaped.queryParams[0]).toMatchObject({ value: '2' })
    expect(shaped.body).toBe('{"t":"abc"}')
    expect(generateCode('curl', shaped)).not.toContain('{{')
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
    expect(generateCode('curl', shaped)).toContain(`boundary=${MULTIPART_BOUNDARY}`)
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
    expect(shape.auth).toEqual({ type: 'bearer', token: 'live-token' })
  })
})
