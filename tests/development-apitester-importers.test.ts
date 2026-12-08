// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { detectImportFormat, importState, toPostmanCollection } from '../src/client/features/development/api-tester/lib/importers'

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
    expect(state.globalVariables).toEqual([expect.objectContaining({ key: 'base', value: 'https://api.example.com' })])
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
