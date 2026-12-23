import { describe, expect, it } from 'vitest'
import { defaultRequest, defaultState, normalizeState } from '../src/shared/development/api-tester/state'
import type { CollectionNode } from '../src/shared/development/api-tester/types'
import {
  effectiveAuth,
  effectiveScripts,
  folderChain,
  inheritedAuthFolder,
  variablesForNode,
} from '../src/client/features/development/api-tester/lib/inheritance'

function folder(id: string, parentId: string | null, extra: Partial<CollectionNode> = {}): CollectionNode {
  return { id, type: 'folder', name: id, parentId, order: 0, tags: [], updatedAt: 0, ...extra }
}

function request(id: string, parentId: string | null, extra: Partial<CollectionNode> = {}): CollectionNode {
  return {
    id,
    type: 'request',
    kind: 'rest',
    name: id,
    parentId,
    order: 0,
    tags: [],
    updatedAt: 0,
    request: defaultRequest(),
    ...extra,
  }
}

const bearer = { ...defaultRequest().auth, type: 'bearer' as const, token: 'outer-token' }
const apiKey = { ...defaultRequest().auth, type: 'apikey-header' as const, keyName: 'X-Key', keyValue: 'k' }

const OUTER = folder('outer', null, {
  preScript: 'pm.environment.set("outer", "1")',
  tests: 'pm.test("outer", () => {})',
  auth: bearer,
  variables: [{ id: 'v1', key: 'base', value: 'https://outer.example.com', enabled: true }],
})
const INNER = folder('inner', OUTER.id, {
  tests: 'pm.test("inner", () => {})',
  variables: [
    { id: 'v2', key: 'base', value: 'https://inner.example.com', enabled: true },
    { id: 'v3', key: 'off', value: 'ignored', enabled: false },
  ],
})
const LEAF = request('leaf', INNER.id)

const NODES = [OUTER, INNER, LEAF]

describe('API Tester folder inheritance', () => {
  it('walks folders outermost first', () => {
    expect(folderChain(NODES, LEAF.id).map((node) => node.id)).toEqual(['outer', 'inner'])
  })

  it('runs parent scripts before the request’s own', () => {
    const child = { ...LEAF, preScript: 'pm.environment.set("leaf", "1")' }
    const scripts = effectiveScripts([...NODES.slice(0, 2), child], child)
    expect(scripts.preScript).toBe(
      'pm.environment.set("outer", "1")\n\npm.environment.set("leaf", "1")',
    )
    expect(scripts.tests).toBe('pm.test("outer", () => {})\n\npm.test("inner", () => {})')
  })

  it('keeps its own auth and otherwise takes the nearest folder’s', () => {
    expect(effectiveAuth(NODES, LEAF)).toBe(bearer)
    expect(inheritedAuthFolder(NODES, LEAF)?.id).toBe('outer')

    const own = request('own', INNER.id, { request: { ...defaultRequest(), auth: apiKey } })
    expect(effectiveAuth([...NODES, own], own).type).toBe('apikey-header')
    expect(inheritedAuthFolder([...NODES, own], own)).toBeNull()

    const noAuth = request('noauth', INNER.id, {
      request: { ...defaultRequest(), auth: { ...defaultRequest().auth, type: 'none' } },
    })
    expect(effectiveAuth([...NODES, noAuth], noAuth).type).toBe('none')
    expect(inheritedAuthFolder([...NODES, noAuth], noAuth)).toBeNull()
  })

  it('migrates legacy request auth none to inherit', () => {
    const legacy = {
      version: 1,
      nodes: [{
        id: 'n1', type: 'request', name: 'Old', parentId: null, order: 1,
        request: { ...defaultRequest(), auth: { ...defaultRequest().auth, type: 'none' } },
      }],
    }
    const migrated = normalizeState(legacy, 'ws')
    expect(migrated.nodes[0]?.request?.auth.type).toBe('inherit')
    expect(migrated.version).toBe(2)
  })

  it('lets the nearest folder override variables, then the environment', () => {
    const state = defaultState('ws-1')
    state.nodes = NODES
    state.globalVariables = [{ id: 'g1', key: 'token', value: 'global', enabled: true }]
    state.environments = [{
      id: 'env-1',
      name: 'Env',
      color: 'blue',
      variables: [{ id: 'e1', key: 'token', value: 'env', enabled: true }],
    }]
    state.activeEnvId = 'env-1'

    const variables = variablesForNode(state, LEAF)
    expect(variables[0]).toMatchObject({ key: 'base', value: 'https://inner.example.com' })
    expect(variables.some((variable) => variable.key === 'off')).toBe(false)
    expect(variables.find((variable) => variable.key === 'token')?.value).toBe('env')
  })
})
