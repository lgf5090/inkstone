// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { defaultRequest, defaultState } from '../src/shared/development/api-tester/state'
import { collectApiDocOperations, generateApiHtml, generateApiMarkdown, generateOpenApi } from '../src/client/features/development/api-tester/lib/api-docs'

function stateWithRequests() {
  const state = defaultState('ws')
  state.nodes = [
    { id: 'f1', type: 'folder', name: 'Users', parentId: null, order: 1, tags: [], updatedAt: 0 },
    {
      id: 'r1', type: 'request', kind: 'rest', name: 'List <users>', parentId: 'f1', order: 1, tags: ['public'], updatedAt: 0,
      description: 'Lists users', lastStatus: 201,
      request: {
        ...defaultRequest(),
        method: 'GET',
        url: 'https://api.example.com/users?page=1',
        headers: [{ id: 'h1', key: 'X-Trace', value: 'abc', enabled: true }, { id: 'h2', key: 'X-Off', value: 'no', enabled: false }],
        auth: { ...defaultRequest().auth, type: 'bearer', token: 'secret' },
      },
    },
    {
      id: 'r2', type: 'request', kind: 'graphql', name: 'Me', parentId: null, order: 2, tags: [], updatedAt: 0,
      request: { ...defaultRequest(), url: 'https://api.example.com/graphql', graphqlQuery: '{ me { id } }', graphqlVariables: '{"x":1}' },
    },
  ]
  return state
}

describe('API documentation generators', () => {
  it('collects operations in folder order with enabled params and headers', () => {
    const operations = collectApiDocOperations(stateWithRequests())
    expect(operations.map((operation) => operation.name)).toEqual(['List <users>', 'Me'])
    expect(operations[0]).toMatchObject({ method: 'GET', folderPath: ['Users'], authType: 'bearer', lastStatus: 201 })
    expect(operations[0]?.params[0]).toMatchObject({ key: 'page', value: '1' })
    expect(operations[0]?.headers.map((header) => header.key)).toEqual(['X-Trace'])
    expect(operations[1]).toMatchObject({ method: 'POST', bodyType: 'json' })
  })

  it('produces markdown and escaped HTML exports', () => {
    const markdown = generateApiMarkdown(stateWithRequests(), 'Demo API')
    expect(markdown).toContain('# Demo API')
    expect(markdown).toContain('### GET List <users> (Users)')
    expect(markdown).toContain('**Last response status:** 201')
    const html = generateApiHtml(stateWithRequests(), 'Demo API')
    expect(html).toContain('List &lt;users&gt;')
    expect(html).not.toContain('List <users>')
  })

  it('produces an OpenAPI 3 document with parameters, auth and request bodies', () => {
    const doc = generateOpenApi(stateWithRequests(), 'Demo') as {
      openapi: string
      components: { securitySchemes: Record<string, unknown> }
      paths: Record<string, Record<string, { parameters?: unknown[]; requestBody?: unknown; security?: unknown }>>
    }
    expect(doc.openapi).toBe('3.0.3')
    expect(doc.components.securitySchemes.bearerAuth).toEqual({ type: 'http', scheme: 'bearer' })
    expect(doc.paths['/users']?.get?.parameters).toHaveLength(2)
    expect(doc.paths['/users']?.get?.security).toEqual([{ bearerAuth: [] }])
    expect(doc.paths['/graphql']?.post?.requestBody).toBeTruthy()
  })
})