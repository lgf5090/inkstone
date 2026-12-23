// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseCurl } from '../src/client/features/development/api-tester/lib/curl-parser'

describe('cURL parser', () => {
  it('parses a bare URL into an empty GET request', () => {
    const { request, warnings } = parseCurl("curl 'https://api.example.com/users?page=1'")
    expect(warnings).toEqual([])
    expect(request.url).toBe('https://api.example.com/users?page=1')
    expect(request.method).toBe('GET')
    expect(request.bodyType).toBe('none')
    expect(request.body).toBe('')
    expect(request.headers).toEqual([])
    expect(request.params).toEqual([])
    expect(request.formFields).toEqual([])
    expect(request.auth.type).toBe('none')
  })

  it('handles single quotes, double quotes, escapes and line continuations', () => {
    const command = `curl "https://api.example.com/items" \\
  -H "X-Note: say \\"hi\\" \\\\ done" \\
  -H 'X-Path: C:\\tmp' \\
  -X PATCH`
    const { request, warnings } = parseCurl(command)
    expect(warnings).toEqual([])
    expect(request.url).toBe('https://api.example.com/items')
    expect(request.method).toBe('PATCH')
    expect(request.headers.map((header) => [header.key, header.value])).toEqual([
      ['X-Note', 'say "hi" \\ done'],
      ['X-Path', 'C:\\tmp'],
    ])
  })

  it('supports long request flags and a bare non-http URL fallback', () => {
    const long = parseCurl('curl --request PUT https://api.example.com/items/1')
    expect(long.warnings).toEqual([])
    expect(long.request.method).toBe('PUT')
    expect(long.request.url).toBe('https://api.example.com/items/1')

    const bare = parseCurl('curl example.com/api -X POST')
    expect(bare.warnings).toEqual([])
    expect(bare.request.url).toBe('example.com/api')
    expect(bare.request.method).toBe('POST')
  })

  it('deduplicates headers, drops content-length and moves bearer auth out of headers', () => {
    const command = `curl https://api.example.com/headers \\
  --header 'Content-Type: text/plain' \\
  -H 'content-type: application/json' \\
  -H 'Content-Length: 99' \\
  -H 'Authorization: Bearer abc.def' \\
  -H 'X-Test: one'`
    const { request, warnings } = parseCurl(command)
    expect(warnings).toEqual([])
    expect(request.headers.map((header) => [header.key, header.value])).toEqual([
      ['content-type', 'application/json'],
      ['X-Test', 'one'],
    ])
    expect(request.auth).toMatchObject({ type: 'bearer', token: 'abc.def' })
  })

  it('decodes a Basic authorization header into auth', () => {
    const encoded = Buffer.from('alice:p@ss:word').toString('base64')
    const { request, warnings } = parseCurl(
      `curl https://api.example.com/auth -H 'Authorization: Basic ${encoded}'`,
    )
    expect(warnings).toEqual([])
    expect(request.headers).toEqual([])
    expect(request.auth).toMatchObject({ type: 'basic', username: 'alice', password: 'p@ss:word' })
  })

  it('keeps auth untouched when a Basic header is not valid base64', () => {
    const { request, warnings } = parseCurl(
      "curl https://api.example.com/auth -H 'Authorization: Basic !!!'",
    )
    expect(warnings).toEqual([])
    expect(request.headers).toEqual([])
    expect(request.auth.type).toBe('none')
  })

  it('maps -u/--user to basic auth and keeps colons inside the password', () => {
    const { request, warnings } = parseCurl(
      "curl https://api.example.com/auth --user 'bob:p@ss:1'",
    )
    expect(warnings).toEqual([])
    expect(request.auth).toMatchObject({ type: 'basic', username: 'bob', password: 'p@ss:1' })
  })

  it('infers JSON and urlencoded bodies from -d/--data', () => {
    const json = parseCurl('curl https://api.example.com/items -X POST -d \'{"a": 1}\'')
    expect(json.warnings).toEqual([])
    expect(json.request.method).toBe('POST')
    expect(json.request.bodyType).toBe('json')
    expect(json.request.body).toBe('{"a": 1}')

    const form = parseCurl(
      "curl https://api.example.com/items -X POST --data 'a=1' --data 'b=two'",
    )
    expect(form.warnings).toEqual([])
    expect(form.request.bodyType).toBe('form-urlencoded')
    expect(form.request.body).toBe('a=1&b=two')
  })

  it('handles --data-raw and --data-binary', () => {
    const raw = parseCurl(
      "curl https://api.example.com/data -X POST --data-raw 'raw text' --data-binary 'more'",
    )
    expect(raw.warnings).toEqual([])
    expect(raw.request.method).toBe('POST')
    expect(raw.request.bodyType).toBe('raw')
    expect(raw.request.body).toBe('raw text&more')

    const json = parseCurl("curl https://api.example.com/data --data-raw '{\"a\":1}'")
    expect(json.warnings).toEqual([])
    expect(json.request.bodyType).toBe('json')
  })

  it('turns -F/--form fields into form-data and replaces duplicate keys', () => {
    const { request, warnings } = parseCurl(
      "curl https://api.example.com/form --form 'name=Ada' -F 'file=@/tmp/a.png' -F 'name=Grace'",
    )
    expect(warnings).toEqual([{ code: 'file_field_unsupported', flag: 'file' }])
    expect(request.method).toBe('POST')
    expect(request.bodyType).toBe('form-data')
    expect(request.body).toBe('')
    expect(request.formFields.map((field) => [field.key, field.value])).toEqual([
      ['file', '@/tmp/a.png'],
      ['name', 'Grace'],
    ])
  })

  it('implies POST for -d unless -X already named a method', () => {
    const implied = parseCurl("curl https://api.example.com/items -d '{\"a\":1}'")
    expect(implied.warnings).toEqual([])
    expect(implied.request.method).toBe('POST')
    expect(implied.request.bodyType).toBe('json')

    const explicit = parseCurl("curl https://api.example.com/items -X GET -d '{\"a\":1}'")
    expect(explicit.warnings).toEqual([])
    expect(explicit.request.method).toBe('GET')
  })

  it('does not consume the URL for the argument-less -O flag', () => {
    const { request, warnings } = parseCurl('curl -O https://api.example.com/export.csv')
    expect(warnings).toEqual([])
    expect(request.url).toBe('https://api.example.com/export.csv')
    expect(request.method).toBe('GET')
  })

  it('refuses an unknown -X method instead of storing it', () => {
    const { request, warnings } = parseCurl('curl https://api.example.com/items -X FETCH')
    expect(warnings).toEqual([{ code: 'invalid_method', flag: 'FETCH' }])
    expect(request.method).toBe('GET')
  })

  it('ignores structural no-op flags and consumes the arguments of output/flags with values', () => {
    const command =
      'curl https://api.example.com/skip -L -k --compressed -s -S -i -v -o out.txt ' +
      '--connect-timeout 5 -m 10 -A agent -e referer'
    const { request, warnings } = parseCurl(command)
    expect(warnings).toEqual([])
    expect(request.url).toBe('https://api.example.com/skip')
    expect(request.method).toBe('GET')
    expect(request.headers).toEqual([])
    expect(request.bodyType).toBe('none')
  })

  it('reports unknown flags with their flag text', () => {
    const { request, warnings } = parseCurl('curl https://api.example.com/unknown --nope -Z')
    expect(request.url).toBe('https://api.example.com/unknown')
    expect(warnings).toEqual([
      { code: 'unknown_flag', flag: '--nope' },
      { code: 'unknown_flag', flag: '-Z' },
    ])
  })

  it('reads --url and form-string fields without file warnings', () => {
    const { request, warnings } = parseCurl(
      "curl --url 'https://api.example.com/upload' --form-string 'note=@literal' --form 'name=Ada'",
    )
    expect(warnings).toEqual([])
    expect(request.url).toBe('https://api.example.com/upload')
    expect(request.method).toBe('POST')
    expect(request.bodyType).toBe('form-data')
    expect(request.formFields.map((field) => [field.key, field.value])).toEqual([
      ['note', '@literal'],
      ['name', 'Ada'],
    ])
  })

  it('maps -b/--cookie to a Cookie header', () => {
    const { request, warnings } = parseCurl(
      "curl https://api.example.com/me -b 'session=abc; theme=dark'",
    )
    expect(warnings).toEqual([])
    expect(request.headers.map((header) => [header.key, header.value])).toEqual([
      ['Cookie', 'session=abc; theme=dark'],
    ])
  })

  it('gracefully warns on binary upload paths and proxies instead of swallowing their arguments', () => {
    const upload = parseCurl('curl -T /tmp/report.pdf https://api.example.com/files')
    expect(upload.warnings).toEqual([{ code: 'file_field_unsupported', flag: '/tmp/report.pdf' }])
    expect(upload.request.method).toBe('PUT')
    expect(upload.request.bodyType).toBe('binary')
    expect(upload.request.url).toBe('https://api.example.com/files')

    const proxy = parseCurl('curl -x http://proxy.local:8080 https://api.example.com/me')
    expect(proxy.warnings).toEqual([{ code: 'proxy_unsupported', flag: '-x' }])
    expect(proxy.request.url).toBe('https://api.example.com/me')
  })

  it('encodes --data-urlencode and moves data into the query string with -G', () => {
    const encoded = parseCurl("curl https://api.example.com/search --data-urlencode 'q=hello world' --data-urlencode 'tag=a&b'")
    expect(encoded.warnings).toEqual([])
    expect(encoded.request.method).toBe('POST')
    expect(encoded.request.bodyType).toBe('form-urlencoded')
    expect(encoded.request.body).toBe('q=hello%20world&tag=a%26b')

    const query = parseCurl(
      "curl -G https://api.example.com/search?page=1 --data-urlencode 'q=hello world' -d 'limit=10'",
    )
    expect(query.warnings).toEqual([])
    expect(query.request.method).toBe('GET')
    expect(query.request.body).toBe('')
    expect(query.request.bodyType).toBe('none')
    expect(query.request.url).toBe('https://api.example.com/search?page=1&q=hello%20world&limit=10')
  })

  it('maps --json to a JSON body and JSON headers', () => {
    const { request, warnings } = parseCurl(
      "curl https://api.example.com/items --json '{\"name\":\"Ada\"}'",
    )
    expect(warnings).toEqual([])
    expect(request.method).toBe('POST')
    expect(request.bodyType).toBe('json')
    expect(request.body).toBe('{"name":"Ada"}')
    expect(request.headers.map((header) => [header.key, header.value])).toEqual([
      ['Content-Type', 'application/json'],
      ['Accept', 'application/json'],
    ])
  })

  it('reports a missing argument when a value flag ends the command', () => {
    expect(parseCurl('curl https://api.example.com/missing -H').warnings).toEqual([
      { code: 'missing_flag_arg', flag: '-H' },
    ])
    expect(parseCurl('curl https://api.example.com/missing --data').warnings).toEqual([
      { code: 'missing_flag_arg', flag: '--data' },
    ])
  })
})
