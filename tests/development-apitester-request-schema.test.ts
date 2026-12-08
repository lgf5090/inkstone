// @vitest-environment node
// Request validation at the HTTP boundary: the schemas are the last word on what a client may send,
// so each refusal here is a request the relay never makes.
import { describe, expect, it } from 'vitest'
import { newApiTesterId } from '../src/shared/development/api-tester/ids'
import { defaultState, stateDataOf } from '../src/shared/development/api-tester/state'
import {
  HistoryAppendSchema,
  PROXY_JSON_LIMIT,
  ProxyRequestSchema,
  StatePutSchema,
} from '../src/shared/development/api-tester/schemas'
import { MAX_PROXY_RESPONSE_BYTES, MIN_TIMEOUT_MS } from '../src/shared/development/api-tester/limits'

const PROXY = {
  method: 'GET' as const,
  url: 'https://api.example.com/users',
  headers: [],
  redirect: 'follow' as const,
  timeoutMs: MIN_TIMEOUT_MS,
}

describe('API Tester request schemas', () => {
  it('accepts a minimal proxy request and bounds its transport fields', () => {
    expect(ProxyRequestSchema.safeParse(PROXY).success).toBe(true)

    expect(ProxyRequestSchema.safeParse({ ...PROXY, method: 'FETCH' }).success).toBe(false)
    expect(ProxyRequestSchema.safeParse({ ...PROXY, url: '' }).success).toBe(false)
    expect(ProxyRequestSchema.safeParse({ ...PROXY, timeoutMs: MIN_TIMEOUT_MS - 1 }).success).toBe(false)
    expect(ProxyRequestSchema.safeParse({ ...PROXY, redirect: 'sometimes' }).success).toBe(false)
    expect(PROXY_JSON_LIMIT).toBeGreaterThan(MAX_PROXY_RESPONSE_BYTES - 1)
  })

  it('refuses a request that mixes body sources or names a file field without an id', () => {
    const both = ProxyRequestSchema.safeParse({ ...PROXY, method: 'POST', body: '{}', multipart: [{ key: 'a', value: 'b' }] })
    expect(both.success).toBe(false)

    const fileWithoutId = ProxyRequestSchema.safeParse({
      ...PROXY,
      method: 'POST',
      multipart: [{ key: 'avatar', value: '', isFile: true }],
    })
    expect(fileWithoutId.success).toBe(false)
  })

  it('bounds the state payload and requires an integer revision', () => {
    const workspaceId = newApiTesterId()
    const base = stateDataOf(defaultState(workspaceId))
    expect(StatePutSchema.safeParse({ workspaceId, rev: 0, data: base }).success).toBe(true)
    expect(StatePutSchema.safeParse({ workspaceId, rev: -1, data: base }).success).toBe(false)
    expect(StatePutSchema.safeParse({ workspaceId, rev: 1.5, data: base }).success).toBe(false)
    expect(StatePutSchema.safeParse({ workspaceId: '', rev: 0, data: base }).success).toBe(false)
  })

  it('bounds a history entry and requires its timestamp', () => {
    const workspaceId = newApiTesterId()
    const entry = { id: newApiTesterId(), ts: 1, data: { url: 'https://api.example.com' } }
    expect(HistoryAppendSchema.safeParse({ workspaceId, entry }).success).toBe(true)
    expect(HistoryAppendSchema.safeParse({ workspaceId, entry: { ...entry, ts: 'yesterday' } }).success).toBe(false)
    expect(HistoryAppendSchema.safeParse({ workspaceId, entry: { ...entry, id: '' } }).success).toBe(false)
  })
})
