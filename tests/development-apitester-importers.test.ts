// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { detectImportFormat, importState, importStateWithReport, parseImportText, toPostmanCollection } from '../src/client/features/development/api-tester/lib/importers'

const WORKSPACE = '01m99dahkt0sam38qx3kvew1w1'

const POSTMAN = {
  info: {
    _postman_id: 'abc',
    name: 'Demo',
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  item: [
    {
      name: 'Users',
      item: [
        {
          name: 'List users',
          request: {
            method: 'GET',
            header: [
              { key: 'Accept', value: 'application/json' },
              { key: 'X-Off', value: 'no', disabled: true },
            ],
            url: { raw: 'https://api.example.com/users?page=1', query: [{ key: 'page', value: '1' }] },
          },
        },
        {
          name: 'Create user',
          request: {
            method: 'POST',
            header: [{ key: 'Content-Type', value: 'application/json' }],
            url: { raw: 'https://api.example.com/users' },
            body: { mode: 'raw', raw: '{\"name\":\"a\"}', options: { raw: { language: 'json' } } },
            auth: { type: 'bearer', bearer: [{ key: 'token', value: 'secret', type: 'string' }] },
          },
        },
      ],
    },
    { name: 'Health', request: { method: 'GET', url: { raw: 'https://api.example.com/health' } } },
  ],
  variable: [{ key: 'base', value: 'https://api.example.com' }],
}

const INSOMNIA = {
  _type: 'export',
  __export_format: 4,
  resources: [
    { _id: 'grp1', _type: 'request_group', name: 'Group', parentId: null },
    {
      _id: 'req1', _type: 'request', name: 'Ping', parentId: 'grp1', method: 'GET',
      url: 'https://api.example.com/ping',
      headers: [{ name: 'X-Trace', value: 't1' }, { name: 'X-Off', value: 'no', disabled: true }],
      body: { mimeType: 'application/json', text: '{"a":1}' },
    },
    { _id: 'env1', _type: 'environment', name: 'Staging', data: { token: 'abc' } },
    { _id: 'env2', _type: 'environment', name: 'Base Environment', data: { base: 'https://api.example.com' } },
  ],
}

const OPENAPI = {
  openapi: '3.0.0',
  info: { title: 'Pets', version: '1' },
  servers: [{ url: 'https://api.example.com/v1/' }],
  paths: {
    '/pets': {
      get: {
        summary: 'List pets',
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' } }, { name: 'X-Tenant', in: 'header' }],
      },
      post: {
        summary: 'Create pet',
        requestBody: { content: { 'application/json': { example: { name: 'Rex' } } } },
      },
    },
  },
}

const HAR = {
  log: {
    entries: [
      {
        request: {
          method: 'POST',
          url: 'https://api.example.com/har',
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          postData: { mimeType: 'application/json', text: '{"a":1}' },
        },
      },
    ],
  },
}

describe('format detection', () => {
  it('recognises every format the module reads', () => {
    expect(detectImportFormat(POSTMAN)).toBe('postman-collection')
    expect(detectImportFormat({ name: 'Env', values: [{ key: 'a', value: 'b' }] })).toBe('postman-environment')
    expect(detectImportFormat(INSOMNIA)).toBe('insomnia')
    expect(detectImportFormat(OPENAPI)).toBe('openapi')
    expect(detectImportFormat(HAR)).toBe('har')
    expect(detectImportFormat({ nodes: [] })).toBe('native')
  })

  it('refuses a file it does not read', () => {
    expect(detectImportFormat({ hello: 'world' })).toBeNull()
    expect(detectImportFormat([])).toBeNull()
    expect(detectImportFormat('text')).toBeNull()
  })
})

describe('Postman v2.1', () => {
  it('keeps the folder shape, the query and the disabled header', () => {
    const state = importState(POSTMAN, WORKSPACE)
    const folder = state.nodes.find((node) => node.type === 'folder')
    const list = state.nodes.find((node) => node.name === 'List users')
    const health = state.nodes.find((node) => node.name === 'Health')

    expect(folder?.name).toBe('Users')
    expect(list?.parentId).toBe(folder?.id)
    expect(list?.request?.url).toBe('https://api.example.com/users?page=1')
    expect(list?.request?.headers.find((header) => header.key === 'X-Off')?.enabled).toBe(false)
    expect(health?.parentId).toBeNull()
    expect(state.collectionVariables).toEqual([expect.objectContaining({ key: 'base', value: 'https://api.example.com' })])
  })

  it('carries the body and the bearer token', () => {
    const state = importState(POSTMAN, WORKSPACE)
    const create = state.nodes.find((node) => node.name === 'Create user')
    expect(create?.request?.method).toBe('POST')
    expect(create?.request?.bodyType).toBe('json')
    expect(create?.request?.body).toBe('{"name":"a"}')
    expect(create?.request?.auth).toMatchObject({ type: 'bearer', token: 'secret' })
  })

  it('reads an environment file', () => {
    const state = importState({ name: 'Staging', values: [{ key: 'token', value: 'abc', type: 'secret', enabled: true }] }, WORKSPACE)
    expect(state.environments).toHaveLength(1)
    expect(state.environments[0]?.variables[0]).toMatchObject({ key: 'token', value: 'abc', secret: true })
  })

  it('round-trips through its own export', () => {
    const state = importState(POSTMAN, WORKSPACE)
    const exported = toPostmanCollection(state) as { info: { schema: string }; item: unknown[] }
    expect(exported.info.schema).toContain('v2.1.0')
    expect(exported.item).toHaveLength(2)

    const again = importState(exported, WORKSPACE)
    expect(again.nodes.map((node) => node.name).sort()).toEqual(state.nodes.map((node) => node.name).sort())
    const list = again.nodes.find((node) => node.name === 'List users')
    expect(list?.request?.url).toBe('https://api.example.com/users?page=1')
  })
})

describe('Insomnia v4', () => {
  it('keeps the group, the request and both environments', () => {
    const state = importState(INSOMNIA, WORKSPACE)
    const group = state.nodes.find((node) => node.type === 'folder')
    const ping = state.nodes.find((node) => node.name === 'Ping')

    expect(group?.name).toBe('Group')
    expect(ping?.parentId).toBe(group?.id)
    expect(ping?.request?.url).toBe('https://api.example.com/ping')
    expect(ping?.request?.bodyType).toBe('json')
    expect(ping?.request?.headers.find((header) => header.key === 'X-Off')?.enabled).toBe(false)
    expect(state.environments.map((entry) => entry.name)).toEqual(['Staging'])
    expect(state.globalVariables.map((entry) => entry.key)).toEqual(['base'])
  })
})

describe('OpenAPI', () => {
  it('turns each operation into a request against the first server', () => {
    const state = importState(OPENAPI, WORKSPACE)
    const list = state.nodes.find((node) => node.name === 'List pets')
    const create = state.nodes.find((node) => node.name === 'Create pet')

    expect(state.nodes).toHaveLength(2)
    expect(list?.request?.method).toBe('GET')
    expect(list?.request?.url).toBe('https://api.example.com/v1/pets?limit=')
    expect(list?.request?.headers.map((header) => header.key)).toEqual(['X-Tenant'])
    expect(create?.request?.method).toBe('POST')
    expect(create?.request?.bodyType).toBe('json')
    expect(create?.request?.body).toContain('Rex')
  })
})

describe('HAR', () => {
  it('turns each entry into a request', () => {
    const state = importState(HAR, WORKSPACE)
    const entry = state.nodes[0]
    expect(entry?.request?.method).toBe('POST')
    expect(entry?.request?.url).toBe('https://api.example.com/har')
    expect(entry?.request?.bodyType).toBe('json')
    expect(entry?.request?.body).toBe('{"a":1}')
  })
})

describe('hostile input', () => {
  it('never lets a file decide the workspace it lands in', () => {
    const state = importState({ ...POSTMAN, workspaceId: 'someone-else', nodes: [] }, WORKSPACE)
    expect(state.workspaceId).toBe(WORKSPACE)
  })

  it('refuses a file whose entries are not records', () => {
    const state = importState({ log: { entries: ['nope', 42, null] } }, WORKSPACE)
    expect(state.nodes).toEqual([])
  })

  it('clamps an unknown method to GET', () => {
    const state = importState({
      info: { schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      item: [{ name: 'x', request: { method: 'TRACE', url: { raw: 'https://api.example.com' } } }],
    }, WORKSPACE)
    expect(state.nodes[0]?.request?.method).toBe('GET')
    expect(defaultRequest().method).toBe('GET')
  })
})

describe('Postman scripts, auth and extensions', () => {
  it('carries folder auth, events, file form fields and graphql variables', () => {
    const report = importStateWithReport({
      info: { schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      variable: [{ key: 'base', value: 'https://api.example.com' }],
      item: [{
        name: 'Folder',
        auth: { type: 'basic', basic: [{ key: 'username', value: 'u' }, { key: 'password', value: 'p' }] },
        event: [{ listen: 'prerequest', script: { exec: ['pm.environment.set("a", "1")', ''] } }],
        item: [{
          name: 'Upload',
          event: [{ listen: 'test', script: { exec: ['pm.test("ok", () => {})'] } }],
          request: {
            method: 'POST',
            url: { raw: 'https://api.example.com/upload' },
            body: {
              mode: 'formdata',
              formdata: [{ key: 'file', type: 'file', src: '/tmp/a.png' }, { key: 'note', value: 'hi' }],
            },
          },
        }, {
          name: 'Inherit',
          request: {
            method: 'GET',
            url: { raw: 'https://api.example.com/inherit' },
            auth: { type: 'inherit' },
          },
        }, {
          name: 'Gql',
          request: {
            method: 'POST',
            url: { raw: 'https://api.example.com/graphql' },
            body: { mode: 'graphql', graphql: { query: '{ me { id } }', variables: { a: 1 } } },
          },
        }],
      }],
    }, WORKSPACE)
    const folder = report.state.nodes.find((node) => node.type === 'folder')
    const upload = report.state.nodes.find((node) => node.name === 'Upload')
    const inherit = report.state.nodes.find((node) => node.name === 'Inherit')
    const gql = report.state.nodes.find((node) => node.name === 'Gql')

    expect(folder?.auth).toMatchObject({ type: 'basic', username: 'u', password: 'p' })
    expect(folder?.preScript).toContain('pm.environment.set')
    expect(upload?.tests).toContain('pm.test')
    expect(upload?.request?.bodyType).toBe('form-data')
    expect(upload?.request?.formFields.find((field) => field.key === 'file')).toMatchObject({ isFile: true, fileName: 'a.png' })
    expect(inherit?.request?.auth.type).toBe('inherit')
    expect(gql?.kind).toBe('graphql')
    expect(gql?.request?.graphqlQuery).toBe('{ me { id } }')
    expect(gql?.request?.graphqlVariables).toBe('{"a":1}')
    expect(report.warnings).not.toContain('collection_variables_as_globals')
    expect(report.state.collectionVariables).toEqual([
      expect.objectContaining({ key: 'base', value: 'https://api.example.com', enabled: true }),
    ])
  })

  it('round-trips auth, scripts, graphql, binary and websocket exports', () => {
    const state = importState(POSTMAN, WORKSPACE)
    state.nodes.push({
      id: 'ws1', type: 'request', kind: 'websocket', name: 'Socket', parentId: null, order: 99,
      tags: [], updatedAt: 0, ws: { url: 'wss://api.example.com/ws', headers: [], autoReconnect: true },
    })
    state.nodes.push({
      id: 'digest1', type: 'request', kind: 'rest', name: 'Digest', parentId: null, order: 100,
      tags: [], updatedAt: 0,
      request: { ...defaultRequest(), auth: { ...defaultRequest().auth, type: 'digest', digest: { username: 'alice', password: 'pw', algorithm: 'SHA-256' } } },
    })
    state.nodes.push({
      id: 'aws1', type: 'request', kind: 'rest', name: 'AWS', parentId: null, order: 101,
      tags: [], updatedAt: 0,
      request: {
        ...defaultRequest(),
        auth: {
          ...defaultRequest().auth,
          type: 'aws-sigv4',
          awsSigV4: { accessKeyId: 'AKID', secretAccessKey: 'SECRET', region: 'us-east-1', service: 's3', sessionToken: 'tok' },
        },
      },
    })
    const exported = toPostmanCollection(state)
    const again = importState(exported, WORKSPACE)
    const create = again.nodes.find((node) => node.name === 'Create user')
    const socket = again.nodes.find((node) => node.name === 'Socket')
    const digest = again.nodes.find((node) => node.name === 'Digest')
    const aws = again.nodes.find((node) => node.name === 'AWS')
    expect(create?.request?.auth).toMatchObject({ type: 'bearer', token: 'secret' })
    expect(socket?.kind).toBe('websocket')
    expect(socket?.ws).toMatchObject({ url: 'wss://api.example.com/ws', autoReconnect: true })
    expect(digest?.request?.auth).toMatchObject({ type: 'digest', digest: { username: 'alice', password: 'pw', algorithm: 'SHA-256' } })
    expect(aws?.request?.auth).toMatchObject({
      type: 'aws-sigv4',
      awsSigV4: { accessKeyId: 'AKID', secretAccessKey: 'SECRET', region: 'us-east-1', service: 's3', sessionToken: 'tok' },
    })
  })
})

describe('OpenAPI and Swagger enhancements', () => {
  it('parses YAML documents', () => {
    const parsed = parseImportText('openapi: 3.0.0\ninfo:\n  title: t\npaths: {}\n')
    expect(detectImportFormat(parsed)).toBe('openapi')
  })

  it('resolves refs, path parameters, server variables, examples and auth', () => {
    const state = importState({
      openapi: '3.0.0',
      servers: [{ url: 'https://{env}.example.com/{version}', variables: { env: { default: 'api' }, version: { default: 'v2' } } }],
      components: {
        securitySchemes: {
          key: { type: 'apiKey', in: 'header', name: 'X-Key' },
          bearer: { type: 'http', scheme: 'bearer' },
        },
        parameters: { Id: { name: 'id', in: 'path', required: true, example: '42' } },
        schemas: {
          Pet: { type: 'object', properties: { name: { type: 'string', example: 'Rex' }, tags: { type: 'array', items: { type: 'string' } } } },
        },
      },
      paths: {
        '/pets/{id}': {
          parameters: [{ $ref: '#/components/parameters/Id' }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 10 } }],
          post: {
            summary: 'Update pet',
            security: [{ key: [] }],
            parameters: [{ name: 'X-Tenant', in: 'header', example: 't1' }],
            requestBody: {
              content: {
                'application/json': {
                  examples: { first: { value: { wrapped: true } } },
                },
              },
            },
          },
        },
        '/schema': {
          post: {
            security: [{ bearer: [] }],
            requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } },
          },
        },
      },
    }, WORKSPACE)
    const update = state.nodes.find((node) => node.name === 'Update pet')
    const schema = state.nodes.find((node) => node.request?.url.endsWith('/schema'))
    expect(update?.request?.url).toBe('https://api.example.com/v2/pets/42?limit=10')
    expect(update?.request?.headers.map((header) => header.key)).toEqual(['X-Tenant'])
    expect(update?.request?.body).toContain('"wrapped": true')
    expect(update?.request?.auth).toMatchObject({ type: 'apikey-header', keyName: 'X-Key' })
    expect(schema?.request?.body).toContain('Rex')
    expect(schema?.request?.auth.type).toBe('bearer')
  })

  it('adapts Swagger 2.0 hosts, body parameters, definitions and security', () => {
    const state = importState({
      swagger: '2.0',
      host: 'petstore.example.com',
      basePath: '/v1',
      schemes: ['https'],
      securityDefinitions: { basic: { type: 'basic' } },
      definitions: { Pet: { type: 'object', properties: { name: { type: 'string', example: 'Fido' } } } },
      paths: {
        '/pets': {
          post: {
            summary: 'Add pet',
            security: [{ basic: [] }],
            parameters: [
              { name: 'body', in: 'body', schema: { $ref: '#/definitions/Pet' } },
              { name: 'trace', in: 'header', type: 'string', default: 'yes' },
            ],
          },
        },
      },
    }, WORKSPACE)
    const add = state.nodes[0]
    expect(add?.request?.url).toBe('https://petstore.example.com/v1/pets')
    expect(add?.request?.bodyType).toBe('json')
    expect(add?.request?.body).toContain('Fido')
    expect(add?.request?.headers[0]).toMatchObject({ key: 'trace', value: 'yes' })
    expect(add?.request?.auth.type).toBe('basic')
  })
})

describe('Insomnia and HAR extras', () => {
  it('nests groups, reads graphql/websocket and stringifies object env values', () => {
    const state = importState({
      _type: 'export',
      __export_format: 4,
      resources: [
        { _id: 'child', _type: 'request_group', name: 'Child', parentId: 'parent' },
        { _id: 'parent', _type: 'request_group', name: 'Parent', parentId: null },
        { _id: 'ws', _type: 'websocket', name: 'Sock', parentId: 'child', url: 'wss://x.test/ws', headers: [] },
        {
          _id: 'gql', _type: 'request', name: 'Gql', parentId: 'child', method: 'POST', url: 'https://x.test/graphql',
          body: { mimeType: 'application/graphql', text: '{"query":"{ a }","variables":{"b":2}}' },
        },
        { _id: 'env', _type: 'environment', name: 'Dev', data: { nested: { a: 1 }, count: 2 } },
      ],
    }, WORKSPACE)
    const parent = state.nodes.find((node) => node.name === 'Parent')
    const child = state.nodes.find((node) => node.name === 'Child')
    const sock = state.nodes.find((node) => node.name === 'Sock')
    const gql = state.nodes.find((node) => node.name === 'Gql')
    expect(child?.parentId).toBe(parent?.id)
    expect(sock?.parentId).toBe(child?.id)
    expect(sock?.kind).toBe('websocket')
    expect(gql?.kind).toBe('graphql')
    expect(gql?.request?.graphqlQuery).toBe('{ a }')
    expect(gql?.request?.graphqlVariables).toBe('{"b":2}')
    expect(state.environments[0]?.variables.find((entry) => entry.key === 'nested')?.value).toBe('{"a":1}')
    expect(state.environments[0]?.variables.find((entry) => entry.key === 'count')?.value).toBe('2')
  })

  it('merges HAR query strings, cookies and multipart params', () => {
    const state = importState({
      log: {
        entries: [{
          request: {
            method: 'POST',
            url: 'https://api.example.com/har',
            httpVersion: 'HTTP/1.1',
            queryString: [{ name: 'q', value: '1' }],
            cookies: [{ name: 'sid', value: 'abc' }],
            headers: [{ name: 'Accept', value: '*/*' }],
            postData: {
              mimeType: 'multipart/form-data',
              params: [{ name: 'file', fileName: 'a.txt', value: '' }, { name: 'note', value: 'hi' }],
            },
          },
        }],
      },
    }, WORKSPACE)
    const entry = state.nodes[0]
    expect(entry?.request?.url).toBe('https://api.example.com/har?q=1')
    expect(entry?.request?.headers.find((header) => header.key === 'Cookie')?.value).toBe('sid=abc')
    expect(entry?.request?.bodyType).toBe('form-data')
    expect(entry?.request?.formFields.find((field) => field.key === 'file')).toMatchObject({ isFile: true, fileName: 'a.txt' })
  })
})
