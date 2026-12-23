import { defaultRequest, emptyAuth, kv } from '@shared/development/api-tester/state'
import { HTTP_METHODS } from '@shared/development/api-tester/types'
import type { HttpMethod, HttpRequestConfig } from '@shared/development/api-tester/types'

/**
 * Warnings are returned as stable codes instead of localized text: the UI owns the translation.
 *
 * - `missing_flag_arg`: a flag that needs a value sits at the end of the command.
 * - `unknown_flag`: a dash-prefixed token is not one of the flags handled below.
 * - `invalid_method`: `-X` named something that is not an HTTP method, so the default was kept.
 * - `file_field_unsupported`: `-F name=@path` or `-T path` names a local file that has to be picked in the app.
 * - `proxy_unsupported`: `-x/--proxy` is not supported by the relay and was ignored.
 */
export interface CurlWarning {
  code: 'missing_flag_arg' | 'unknown_flag' | 'invalid_method' | 'file_field_unsupported' | 'proxy_unsupported'
  flag?: string
}

export interface CurlParseResult {
  request: HttpRequestConfig
  warnings: CurlWarning[]
}

/**
 * Small shell tokenizer: single quotes, double quotes, backslash escapes and `\` line
 * continuations. It is not a complete POSIX shell parser, but it covers the commands produced by
 * browser developer tools and the common `curl` flags.
 */
function tokenize(input: string): string[] {
  const tokens: string[] = []
  let index = 0
  const length = input.length
  let current = ''
  let quote: '"' | "'" | null = null
  while (index < length) {
    const character = input[index]
    if (quote) {
      if (character === '\\') {
        // Inside double quotes only $ ` " \ and newline are escapable; single quotes keep the backslash.
        if (quote === '"') {
          const next = input[index + 1]
          if (next === '"' || next === '\\' || next === '$' || next === '`' || next === '\n') {
            current += next
            index += 2
            continue
          }
          current += character
          index++
          continue
        }
        current += character
        index++
        continue
      }
      if (character === quote) {
        quote = null
        index++
        continue
      }
      current += character
      index++
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      index++
      continue
    }
    if (character === '\\') {
      const next = input[index + 1]
      if (next === '\n') {
        index += 2
        continue
      }
      current += next ?? ''
      index += 2
      continue
    }
    if (character === ' ' || character === '\t' || character === '\n' || character === '\r') {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      index++
      continue
    }
    current += character
    index++
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

export function parseCurl(raw: string): CurlParseResult {
  const warnings: CurlWarning[] = []
  const text = raw.trim().replace(/^curl\s+/i, '')
  const tokens = tokenize(text)
  const request: HttpRequestConfig = {
    ...defaultRequest(),
    headers: [],
    params: [],
    formFields: [],
    auth: emptyAuth(),
    body: '',
    bodyType: 'none',
  }

  let explicitMethod = false
  let getMode = false
  let index = 0
  const takeNext = (flag: string): string | null => {
    index++
    if (index >= tokens.length) {
      warnings.push({ code: 'missing_flag_arg', flag })
      return null
    }
    return tokens[index]
  }
  const putHeader = (key: string, value: string) => {
    const lowerKey = key.toLowerCase()
    request.headers = request.headers.filter((item) => item.key.toLowerCase() !== lowerKey)
    request.headers.push(kv(key, value, true))
  }
  const appendQuery = (query: string) => {
    if (!query) return
    const hashIndex = request.url.indexOf('#')
    const hash = hashIndex >= 0 ? request.url.slice(hashIndex) : ''
    const base = hashIndex >= 0 ? request.url.slice(0, hashIndex) : request.url
    const separator = base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?'
    request.url = `${base}${separator}${query}${hash}`
  }
  const appendBody = (chunk: string, type?: 'json' | 'form-urlencoded') => {
    request.body = request.body ? `${request.body}&${chunk}` : chunk
    if (type === 'json' || (!type && /^\s*[{[]/.test(request.body))) request.bodyType = 'json'
    else if (type === 'form-urlencoded' || /^[^=]+=[^&]*(&[^=]+=[^&]*)*$/.test(request.body)) request.bodyType = 'form-urlencoded'
    else request.bodyType = 'raw'
    if (!explicitMethod) request.method = getMode ? 'GET' : 'POST'
  }

  while (index < tokens.length) {
    const token = tokens[index]

    // URL: the first bare http(s) token. Other bare tokens are accepted below as a fallback.
    if (!token.startsWith('-') && /^https?:\/\//i.test(token)) {
      request.url = token
      index++
      continue
    }

    switch (token) {
      case '-X':
      case '--request': {
        const method = takeNext(token)
        if (method) {
          const upper = method.toUpperCase()
          // `-X` is unchecked text in a pasted command. Casting it to `HttpMethod` put a value the
          // store would reject on the next load into the request, where it silently became GET.
          if ((HTTP_METHODS as readonly string[]).includes(upper)) {
            request.method = upper as HttpMethod
            explicitMethod = true
          } else {
            warnings.push({ code: 'invalid_method', flag: method })
          }
        }
        break
      }
      case '--url': {
        const url = takeNext(token)
        if (url) request.url = url
        break
      }
      case '-H':
      case '--header': {
        const header = takeNext(token)
        if (header) {
          const separator = header.indexOf(':')
          if (separator > -1) {
            const key = header.slice(0, separator).trim()
            const value = header.slice(separator + 1).trim()
            const lowerKey = key.toLowerCase()
            if (lowerKey === 'content-length') break
            if (lowerKey === 'authorization' && /^bearer\s+/i.test(value)) {
              request.auth = { ...request.auth, type: 'bearer', token: value.replace(/^bearer\s+/i, '') }
              break
            }
            if (lowerKey === 'authorization' && /^basic\s+/i.test(value)) {
              try {
                const decoded = atob(value.replace(/^basic\s+/i, ''))
                const [username, ...rest] = decoded.split(':')
                request.auth = { ...request.auth, type: 'basic', username: username ?? '', password: rest.join(':') }
              } catch {
                // Invalid base64: leave the auth configuration untouched.
              }
              break
            }
            putHeader(key, value)
          }
        }
        break
      }
      case '-b':
      case '--cookie': {
        const cookie = takeNext(token)
        if (cookie) {
          if (cookie.includes('=')) putHeader('Cookie', cookie)
          else warnings.push({ code: 'file_field_unsupported', flag: cookie })
        }
        break
      }
      case '-d':
      case '--data':
      case '--data-raw':
      case '--data-binary': {
        const body = takeNext(token)
        if (body !== null) {
          appendBody(body)
        }
        break
      }
      case '--data-urlencode': {
        const field = takeNext(token)
        if (field !== null) {
          const atIndex = field.indexOf('@')
          const eqIndex = field.indexOf('=')
          if (atIndex > -1 && (eqIndex === -1 || atIndex < eqIndex)) {
            warnings.push({ code: 'file_field_unsupported', flag: field })
            break
          }
          const encoded = eqIndex > -1
            ? `${field.slice(0, eqIndex)}=${encodeURIComponent(field.slice(eqIndex + 1))}`
            : encodeURIComponent(field)
          appendBody(encoded, 'form-urlencoded')
        }
        break
      }
      case '-G':
      case '--get': {
        getMode = true
        if (!explicitMethod) request.method = 'GET'
        break
      }
      case '--json': {
        const body = takeNext(token)
        if (body !== null) {
          appendBody(body, 'json')
          if (!request.headers.some((header) => header.key.toLowerCase() === 'content-type')) {
            putHeader('Content-Type', 'application/json')
          }
          if (!request.headers.some((header) => header.key.toLowerCase() === 'accept')) {
            putHeader('Accept', 'application/json')
          }
        }
        break
      }
      case '-F':
      case '--form':
      case '--form-string': {
        const field = takeNext(token)
        if (field) {
          const separator = field.indexOf('=')
          if (separator > -1) {
            const key = field.slice(0, separator)
            const value = field.slice(separator + 1)
            request.formFields = request.formFields.filter((item) => item.key !== key)
            request.formFields.push(kv(key, value, true))
            request.bodyType = 'form-data'
            // A local path cannot be read from the browser, so the field keeps the path and the reader
            // is told to pick the file. `--form-string` treats the value literally and never warns.
            if (token !== '--form-string' && (value.startsWith('@') || value.startsWith('<'))) {
              warnings.push({ code: 'file_field_unsupported', flag: key })
            }
            if (!explicitMethod) {
              request.method = 'POST'
            }
          }
        }
        break
      }
      case '-T':
      case '--upload-file': {
        const path = takeNext(token)
        if (path) {
          request.bodyType = 'binary'
          request.body = ''
          warnings.push({ code: 'file_field_unsupported', flag: path })
          if (!explicitMethod) request.method = 'PUT'
        }
        break
      }
      case '-x':
      case '--proxy': {
        const proxy = takeNext(token)
        if (proxy !== null) warnings.push({ code: 'proxy_unsupported', flag: token })
        break
      }
      case '-u':
      case '--user': {
        const user = takeNext(token)
        if (user) {
          const [username, ...rest] = user.split(':')
          request.auth = {
            ...request.auth,
            type: 'basic',
            username: username ?? '',
            password: rest.join(':'),
          }
        }
        break
      }
      case '-L':
      case '--location':
      case '-k':
      case '--insecure':
      case '--compressed':
      case '-s':
      case '--silent':
      case '-S':
      case '--show-error':
      case '-i':
      case '--include':
      case '-v':
      case '--verbose':
        // These flags do not change the request structure.
        break
      case '-o':
      case '--output':
      case '-w':
      case '--write-out':
      case '--connect-timeout':
      case '-m':
      case '--max-time':
      case '-A':
      case '--user-agent':
      case '-e':
      case '--referer':
        // These flags do not affect the request, but their argument must be consumed.
        index++
        break
      case '-O':
      case '--remote-name':
        // No argument: `-O` means "write the body to a file named after the URL". Treating it as one
        // swallowed the URL that followed and produced a request with no destination.
        break
      default:
        if (!token.startsWith('-') && !request.url) {
          request.url = token
        } else if (token.startsWith('-')) {
          warnings.push({ code: 'unknown_flag', flag: token })
        }
        break
    }
    index++
  }

  // Form fields always imply form-data, even if a flag combination skipped the branch above.
  if (request.formFields.length > 0 && request.bodyType === 'none') {
    request.bodyType = 'form-data'
  }
  // `-G/--get` turns accumulated data into query parameters instead of a body.
  if (getMode && request.body) {
    appendQuery(request.body)
    request.body = ''
    request.bodyType = 'none'
  }
  // An empty raw body is not a body.
  if (request.bodyType === 'raw' && !request.body) {
    request.bodyType = 'none'
  }

  return { request, warnings }
}
