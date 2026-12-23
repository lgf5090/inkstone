// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { generateCode } from '../src/client/features/development/api-tester/lib/codegen'
import {
  MULTIPART_BOUNDARY,
  prepareCodegenRequest,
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

  it('pre-signs JWT and AWS SigV4 into generated headers and notes runtime Digest', async () => {
    const now = Date.UTC(2024, 0, 2, 3, 4, 5)
    const jwtRequest = {
      ...defaultRequest(),
      url: 'https://api.example.com/users?page={{page}}',
      auth: {
        ...defaultRequest().auth,
        type: 'jwt' as const,
        jwt: { algorithm: 'HS256' as const, secret: '{{secret}}', issuer: 'inkstone', audience: '', subject: '', expiresInSec: 60 },
      },
    }
    const jwt = await prepareCodegenRequest(jwtRequest, 'rest', [{ key: 'secret', value: 's3cr3t' }, { key: 'page', value: '2' }], now)
    expect(jwt.notice).toBeUndefined()
    expect(jwt.request.auth).toBeUndefined()
    const jwtHeader = jwt.request.headers.find((header) => header.key === 'Authorization')?.value
    expect(jwtHeader).toMatch(/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
    const token = jwtHeader?.slice('Bearer '.length) ?? ''
    const payloadText = token.split('.')[1]?.replace(/-/g, '+').replace(/_/g, '/') ?? ''
    expect(JSON.parse(atob(payloadText))).toEqual({
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 60,
      iss: 'inkstone',
    })
    expect(generateCode('curl', jwt.request)).toContain(`Authorization: Bearer ${token}`)

    const awsRequest = {
      ...defaultRequest(),
      method: 'POST' as const,
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      bodyType: 'json' as const,
      body: '{"a":1}',
      auth: {
        ...defaultRequest().auth,
        type: 'aws-sigv4' as const,
        awsSigV4: {
          accessKeyId: 'AKIDEXAMPLE',
          secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
          region: 'us-east-1',
          service: 's3',
          sessionToken: '',
        },
      },
    }
    const aws = await prepareCodegenRequest(awsRequest, 'rest', [], now)
    expect(aws.notice).toBeUndefined()
    expect(aws.request.headers.find((header) => header.key === 'Authorization')?.value).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20240102\/us-east-1\/s3\/aws4_request/)
    expect(aws.request.headers.find((header) => header.key === 'x-amz-date')?.value).toBe('20240102T030405Z')
    expect(generateCode('curl', aws.request)).toContain('x-amz-date: 20240102T030405Z')

    const digestRequest = {
      ...defaultRequest(),
      auth: {
        ...defaultRequest().auth,
        type: 'digest' as const,
        digest: { username: 'alice', password: 'pw', algorithm: 'MD5' as const },
      },
    }
    const digest = await prepareCodegenRequest(digestRequest, 'rest', [])
    expect(digest.notice).toBe('digest_challenge')
    expect(digest.request.authNotice).toBe('digest_challenge')
    expect(generateCode('curl', digest.request)).toContain("Digest authentication answers the server's 401 WWW-Authenticate challenge at runtime")
    expect(generateCode('curl', digest.request)).not.toContain('Authorization: Digest')

    const missing = await prepareCodegenRequest({
      ...jwtRequest,
      auth: { ...defaultRequest().auth, type: 'jwt' as const },
    }, 'rest', [])
    expect(missing.notice).toBe('auth_config')
    expect(generateCode('curl', missing.request)).toContain('Authentication credentials are incomplete')
  })

  it('adds Accept: text/event-stream to generated requests when the stream toggle is on', () => {
    const request = { ...defaultRequest(), url: 'https://api.example.com/events', stream: true }
    const shaped = toCodegenRequest(request, 'rest', [])
    expect(shaped.headers.find((header) => header.key === 'Accept')?.value).toBe('text/event-stream')
    expect(generateCode('curl', shaped)).toContain('Accept: text/event-stream')

    const withExplicit = toCodegenRequest({
      ...request,
      headers: [{ id: 'a', key: 'accept', value: 'application/json', enabled: true }],
    }, 'rest', [])
    expect(withExplicit.headers.filter((header) => header.key.toLowerCase() === 'accept')).toEqual([
      { key: 'Accept', value: 'text/event-stream', enabled: true },
    ])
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
