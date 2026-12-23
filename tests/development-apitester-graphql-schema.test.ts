// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { completionFields, parseIntrospection, rootFields } from '../src/client/features/development/api-tester/lib/graphql-schema'

const BODY = JSON.stringify({
  data: {
    __schema: {
      queryType: { name: 'Query' },
      mutationType: { name: 'Mutation' },
      types: [
        {
          kind: 'OBJECT',
          name: 'Query',
          description: 'Root query',
          fields: [
            { name: 'user', description: 'Look up one user', args: [{ name: 'id', type: { kind: 'NON_NULL', ofType: { kind: 'SCALAR', name: 'ID' } } }], type: { kind: 'OBJECT', name: 'User' } },
            { name: 'users', type: { kind: 'LIST', ofType: { kind: 'OBJECT', name: 'User' } } },
          ],
        },
        { kind: 'OBJECT', name: 'Mutation', fields: [{ name: 'createUser', type: { kind: 'OBJECT', name: 'User' }, args: [] }] },
        { kind: 'OBJECT', name: 'User', fields: [{ name: 'id', type: { kind: 'NON_NULL', ofType: { kind: 'SCALAR', name: 'ID' } } }] },
        { kind: 'OBJECT', name: '__Schema', fields: [] },
      ],
    },
  },
})

describe('GraphQL schema introspection helpers', () => {
  it('parses root types, fields, args and nested type wrappers', () => {
    const schema = parseIntrospection(BODY)
    expect(schema?.queryType).toBe('Query')
    expect(schema?.mutationType).toBe('Mutation')
    expect(schema?.types.map((type) => type.name)).toEqual(['Mutation', 'Query', 'User'])
    const query = schema?.types.find((type) => type.name === 'Query')
    expect(query?.fields[0]).toMatchObject({ name: 'user', description: 'Look up one user', type: 'User' })
    expect(query?.fields[0]?.args).toEqual([{ name: 'id', type: 'ID!', description: undefined }])
    expect(query?.fields[1]?.type).toBe('[User]')
  })

  it('returns root and filtered completion candidates', () => {
    const schema = parseIntrospection(BODY)!
    expect(rootFields(schema).map((field) => field.name)).toEqual(['user', 'users', 'createUser'])
    expect(completionFields(schema, null, 'use').map((field) => field.name)).toEqual(['user', 'users'])
    expect(completionFields(schema, 'User', '').map((field) => field.name)).toEqual(['id'])
  })

  it('returns null for non-introspection JSON and invalid bodies', () => {
    expect(parseIntrospection('{"errors":[{"message":"no"}]}')).toBeNull()
    expect(parseIntrospection('not json')).toBeNull()
  })
})