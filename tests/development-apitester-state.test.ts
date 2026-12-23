// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  STATE_MIGRATIONS,
  defaultRequest,
  defaultSettings,
  normalizeState,
  stateDataOf,
  stateVersionOf,
} from '../src/shared/development/api-tester/state'
import { API_TESTER_STATE_VERSION, MAX_NODES, MAX_TAGS, MAX_TEXT_BODY_BYTES } from '../src/shared/development/api-tester/limits'

describe('API tester state normalization', () => {
  it('fills defaults for a missing state', () => {
    const state = normalizeState(null, 'workspace')
    expect(state.workspaceId).toBe('workspace')
    expect(state.nodes).toEqual([])
    expect(state.settings).toEqual(defaultSettings())
    expect(state.activeEnvId).toBeNull()
  })

  it('keeps known fields and clamps arrays', () => {
    const nodes = Array.from({ length: MAX_NODES + 10 }, (_, index) => ({
      id: `node-${index}`,
      type: 'request' as const,
      name: `Request ${index}`,
      tags: ['tag'],
    }))
    const tags = Array.from({ length: MAX_TAGS + 10 }, (_, index) => ({
      id: `tag-${index}`,
      name: `Tag ${index}`,
      parentId: null,
      color: 'blue',
      sortOrder: index,
      createdAt: 1,
    }))
    const state = normalizeState({ nodes, tags, settings: { timeoutMs: 999_999, splitDirection: 'horizontal' } }, 'ws')
    expect(state.nodes.length).toBe(MAX_NODES)
    expect(state.tags.length).toBe(MAX_TAGS)
    expect(state.settings.timeoutMs).toBe(120_000)
    expect(state.settings.splitDirection).toBe('horizontal')
    expect(state.nodes[0]?.tags).toEqual([])
  })

  it('drops dangling tag references and invalid active environments', () => {
    const state = normalizeState(
      {
        nodes: [{ id: 'n1', type: 'request', name: 'A', tags: ['missing', 't1'] }],
        tags: [{ id: 't1', name: 'One' }],
        environments: [{ id: 'e1', name: 'Env', variables: [{ id: 'v1', key: 'a', value: 'b' }] }],
        activeEnvId: 'missing',
      },
      'ws',
    )
    expect(state.nodes[0]?.tags).toEqual(['t1'])
    expect(state.activeEnvId).toBeNull()
    expect(state.environments[0]?.variables[0]?.enabled).toBe(true)
  })

  it('strips history from the persisted state payload', () => {
    const state = normalizeState({ history: [{ id: 'h1' }] }, 'ws')
    const data = stateDataOf(state)
    expect('history' in data).toBe(false)
    expect(defaultRequest().headers[0]?.key).toBe('Content-Type')
  })

  it('repairs malformed nested requests and cyclic parent chains instead of crashing', () => {
    const state = normalizeState(
      {
        nodes: [
          { id: 'n1', type: 'request', name: 'Broken', parentId: 'n2', request: [] },
          { id: 'n2', type: 'folder', name: 'Folder', parentId: 'n1' },
          { id: 'n2', type: 'request', name: 'Duplicate id' },
        ],
        tags: [
          { id: 'a', name: 'A', parentId: 'b' },
          { id: 'b', name: 'B', parentId: 'a' },
        ],
      },
      'ws',
    )
    expect(state.nodes).toHaveLength(2)
    expect(state.nodes[0]?.request?.method).toBe('GET')
    expect(state.nodes[0]?.request?.params).toEqual([])
    expect(state.nodes[0]?.request?.auth.type).toBe('inherit')
    expect(state.nodes.some((node) => node.parentId === node.id)).toBe(false)
    expect(state.tags.some((tag) => tag.parentId === tag.id)).toBe(false)
  })

  it('defaults cookies and normalizes stored cookie attributes', () => {
    const state = normalizeState(
      {
        cookies: [
          { id: 'c1', name: 'sid', value: 'v', domain: '.Example.COM', path: '/api', secure: true, expiresAt: 9_000_000_000_000, sameSite: 'Strict', updatedAt: 5 },
          { id: 'c2', name: '', value: 'ignored' },
          { id: 'c3', name: 'bad', value: 'x', domain: 'example.com', sameSite: 'Loose' },
        ],
      },
      'ws',
    )
    expect(state.cookies).toEqual([
      { id: 'c1', name: 'sid', value: 'v', domain: 'example.com', path: '/api', expiresAt: 9_000_000_000_000, secure: true, httpOnly: undefined, sameSite: 'Strict', updatedAt: 5 },
      { id: 'c3', name: 'bad', value: 'x', domain: 'example.com', path: '/', expiresAt: undefined, secure: undefined, httpOnly: undefined, sameSite: undefined, updatedAt: undefined },
    ])
  })

  it('keeps a per-request timeout inside the allowed range', () => {
    const state = normalizeState(
      {
        nodes: [
          { id: 'a', type: 'request', name: 'A', request: { timeoutMs: 5_000 } },
          { id: 'b', type: 'request', name: 'B', request: { timeoutMs: 10_000_000 } },
          { id: 'c', type: 'request', name: 'C', request: {} },
        ],
      },
      'ws',
    )
    const byId = new Map(state.nodes.map((node) => [node.id, node.request?.timeoutMs]))
    expect(byId.get('a')).toBe(5_000)
    expect(byId.get('b')).toBe(120_000)
    expect(byId.get('c')).toBeUndefined()
  })

  it('renumbers siblings densely and refuses a non-finite order', () => {
    const state = normalizeState(
      {
        nodes: [
          { id: 'a', type: 'request', name: 'A', parentId: null, order: 7 },
          { id: 'b', type: 'request', name: 'B', parentId: null, order: 7 },
          { id: 'c', type: 'request', name: 'C', parentId: null, order: Number.NaN },
          { id: 'd', type: 'request', name: 'D', parentId: 'f', order: 42 },
          { id: 'f', type: 'folder', name: 'F', parentId: null, order: 1 },
        ],
      },
      'ws',
    )
    const byId = new Map(state.nodes.map((node) => [node.id, node.order]))
    // NaN becomes 0, so C sorts first; ties (A and B at 7) keep their array order.
    expect(byId.get('c')).toBe(1)
    expect(byId.get('f')).toBe(2)
    expect(byId.get('a')).toBe(3)
    expect(byId.get('b')).toBe(4)
    expect(byId.get('d')).toBe(1)
  })

  it('truncates a CJK body by UTF-8 bytes and never splits a character', () => {
    const state = normalizeState(
      {
        nodes: [{
          id: 'n1',
          type: 'request',
          name: 'Big',
          request: { bodyType: 'raw', body: '汉'.repeat(MAX_TEXT_BODY_BYTES) },
        }],
      },
      'ws',
    )
    const body = state.nodes[0]?.request?.body ?? ''
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(MAX_TEXT_BODY_BYTES)
    expect(body.endsWith('汉')).toBe(true)
  })

  it('reports the declared schema version and runs each migration step it has', () => {
    expect(stateVersionOf({ version: 3 })).toBe(3)
    expect(stateVersionOf({})).toBe(API_TESTER_STATE_VERSION)
    expect(stateVersionOf(null)).toBe(API_TESTER_STATE_VERSION)

    STATE_MIGRATIONS[API_TESTER_STATE_VERSION - 1] = (data) => ({
      ...data,
      nodes: [{ id: 'migrated', type: 'request', name: 'Migrated' }],
    })
    try {
      const state = normalizeState({ version: API_TESTER_STATE_VERSION - 1 }, 'ws')
      expect(state.nodes.map((node) => node.id)).toEqual(['migrated'])
      expect(state.version).toBe(API_TESTER_STATE_VERSION)
    } finally {
      delete STATE_MIGRATIONS[API_TESTER_STATE_VERSION - 1]
    }
  })
})
