// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { CERTHUB_API_ENDPOINTS, CERTHUB_API_ERROR_CODES, buildCerthubOpenApi, curlSnippet, fetchSnippet } from '../src/client/features/development/certhub/certhub-api-docs'
import { inventoryCsv } from '../src/client/features/development/certhub/CerthubCertificatesPage'
import type { CerthubOrderSummary } from '../src/shared/development/certhub/types'

beforeEach(async () => {
  await initI18n()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('CertHub API documentation', () => {
  it('covers every open endpoint and exports a valid OpenAPI 3.1 document', () => {
    expect(CERTHUB_API_ENDPOINTS.map((endpoint) => endpoint.path)).toEqual([
      '/v1/orders',
      '/v1/orders',
      '/v1/orders/:id',
      '/v1/orders/:id/download',
      '/v1/orders/:id/export',
      '/v1/orders/:id/actions',
      '/v1/orders/:id/revoke',
    ])
    const document = buildCerthubOpenApi() as { openapi: string; paths: Record<string, Record<string, unknown>> }
    expect(document.openapi).toBe('3.1.0')
    expect(Object.keys(document.paths)).toHaveLength(6)
    expect(Object.keys(document.paths['/v1/orders/{id}/actions'] ?? {})).toEqual(['post'])
    const operation = document.paths['/v1/orders']?.post as { requestBody?: { content?: Record<string, { schema?: { example?: unknown } }> } }
    expect(operation.requestBody?.content?.['application/json']?.schema?.example).toMatchObject({ ca: 'lets-encrypt' })
  })

  it('generates runnable snippets with idempotency only where the endpoint accepts it', () => {
    const create = CERTHUB_API_ENDPOINTS[0]!
    const list = CERTHUB_API_ENDPOINTS[1]!
    expect(curlSnippet(create)).toContain('Idempotency-Key')
    expect(fetchSnippet(create)).toContain("'Idempotency-Key': crypto.randomUUID()")
    expect(curlSnippet(list)).not.toContain('Idempotency-Key')
    expect(fetchSnippet(list)).not.toContain('Idempotency-Key')
  })

  it('documents actual API error codes and translates every one', () => {
    expect(CERTHUB_API_ERROR_CODES).toContain('bad_request')
    expect(CERTHUB_API_ERROR_CODES).toContain('unauthenticated')
    expect(CERTHUB_API_ERROR_CODES).not.toContain('invalid_request')
    for (const code of CERTHUB_API_ERROR_CODES) {
      const text = t(`development.certhub.api.error.${code}` as never)
      expect(text).not.toBe(`development.certhub.api.error.${code}`)
    }
  })
})

describe('certificate inventory export', () => {
  it('escapes CSV values and keeps the header row stable', () => {
    const order: CerthubOrderSummary = {
      id: 'order-1',
      status: 'issued',
      ca: 'lets-encrypt',
      keyAlgorithm: 'eccp256',
      autoRenew: true,
      tags: ['prod', 'edge'],
      note: '',
      source: 'web' as const,
      primaryDomain: 'example.com',
      domainCount: 1,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      certNotAfter: 1_800_000_000_000,
      renewAt: null,
      failureCode: 'note,"quoted"',
      hasCertificate: true,
      hasPrivateKey: true,
      daysLeft: 30,
    }
    const [header, row] = inventoryCsv([order]).split('\r\n')
    expect(header).toBe('id,primaryDomain,status,ca,keyAlgorithm,autoRenew,domainCount,source,tags,note,createdAt,certNotAfter,renewAt,daysLeft,failureCode')
    expect(row).toContain('prod;edge')
    expect(row).toContain('"note,""quoted"""')
    expect(row).toContain(new Date(1_800_000_000_000).toISOString())
  })
})