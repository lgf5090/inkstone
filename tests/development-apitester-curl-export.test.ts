import { beforeAll, describe, expect, it } from 'vitest'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import type { CollectionNode } from '../src/shared/development/api-tester/types'
import { initI18n } from '../src/client/lib/i18n'
import {
  collectionCurlScript,
  curlExportFileName,
} from '../src/client/features/development/api-tester/lib/curl-export'

beforeAll(async () => {
  await initI18n()
})

function folder(id: string, name: string, parentId: string | null, order: number): CollectionNode {
  return { id, type: 'folder', name, parentId, order, tags: [], updatedAt: 0 }
}

function request(
  id: string,
  name: string,
  parentId: string | null,
  order: number,
  patch: Partial<CollectionNode> = {},
): CollectionNode {
  return {
    id,
    type: 'request',
    kind: 'rest',
    name,
    parentId,
    order,
    tags: [],
    updatedAt: 0,
    request: { ...defaultRequest(), url: `https://api.example.com/${id}` },
    ...patch,
  }
}

const ROOT = folder('folder-root', 'Payments', null, 1)
const NESTED = folder('folder-nested', 'Refunds', ROOT.id, 2)
const LIST = request('req-list', 'List payments', ROOT.id, 1, {
  request: { ...defaultRequest(), method: 'GET', url: '{{base}}/payments' },
})
const CREATE = request('req-create', 'Create payment', NESTED.id, 1, {
  request: {
    ...defaultRequest(),
    method: 'POST',
    url: 'https://api.example.com/payments',
    headers: [{ id: 'h1', key: 'Content-Type', value: 'application/json', enabled: true }],
    bodyType: 'json',
    body: '{"amount":10}',
  },
})
const SOCKET = request('req-socket', 'Live updates', ROOT.id, 1, {
  kind: 'websocket',
  request: undefined,
  ws: { url: 'wss://api.example.com/live', headers: [] },
})

const NODES = [ROOT, NESTED, LIST, CREATE, SOCKET]

describe('API Tester cURL export', () => {
  it('writes every request under the folder as one shell script', async () => {
    const script = await collectionCurlScript(NODES, ROOT, [{ key: 'base', value: 'https://api.example.com' }])
    expect(script.startsWith('#!/usr/bin/env bash')).toBe(true)
    expect(script).toContain('# Payments')
    expect(script).toContain('# List payments')
    expect(script).toContain("curl --location 'https://api.example.com/payments'")
    expect(script).toContain('# Create payment')
    expect(script).toContain("--request 'POST'")
    expect(script).toContain('--header')
    expect(script).toContain('--data')
  })

  it('names a WebSocket node instead of dropping it silently', async () => {
    const script = await collectionCurlScript(NODES, ROOT, [])
    expect(script).toContain('# Live updates:')
    expect(script).not.toContain('wss://api.example.com/live')
  })

  it('says so when a folder has nothing to export', async () => {
    const empty = folder('folder-empty', 'Empty', null, 1)
    const script = await collectionCurlScript([empty], empty, [])
    expect(script).toContain('no requests to export')
  })

  it('signs dynamic auth while exporting a collection script', async () => {
    const signed = request('req-jwt', 'Signed request', ROOT.id, 1, {
      request: {
        ...defaultRequest(),
        url: 'https://api.example.com/secure',
        auth: {
          ...defaultRequest().auth,
          type: 'jwt',
          jwt: { algorithm: 'HS256', secret: 'secret', issuer: '', audience: '', subject: '', expiresInSec: 60 },
        },
      },
    })
    const script = await collectionCurlScript([ROOT, signed], ROOT, [])
    expect(script).toContain('Authorization: Bearer ')
    expect(script).not.toContain('{{')
  })

  it('builds a filename a shell can keep', () => {
    expect(curlExportFileName('Payments / Refunds')).toBe(
      `Payments-Refunds-curl-${new Date().toISOString().slice(0, 10)}.sh`,
    )
    expect(curlExportFileName('***')).toBe(`collection-curl-${new Date().toISOString().slice(0, 10)}.sh`)
  })
})
