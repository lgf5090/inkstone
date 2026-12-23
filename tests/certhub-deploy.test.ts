import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SubjectAlternativeNameExtension, X509CertificateGenerator } from '@peculiar/x509'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { importCertificateForUser } from '../src/worker/development/certhub/import'
import { deployOrderCertificate } from '../src/worker/development/certhub/deploy'
import { updateSettings } from '../src/worker/development/certhub/store'
import { newId } from '../src/worker/lib/id'
import type { AppBindings } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'

const USER = newId()
let sqlite: DatabaseSync
let env: AppBindings['Bindings']

async function makeCertificate(): Promise<string> {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const cert = await X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: 'CN=example.com',
    notBefore: new Date(Date.now() - 3_600_000),
    notAfter: new Date(Date.now() + 30 * 86_400_000),
    keys,
    extensions: [new SubjectAlternativeNameExtension([{ type: 'dns', value: 'example.com' }])],
  })
  return cert.toString('pem')
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite), { FILES: testR2Bucket() })
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('certificate deployment webhook', () => {
  it('posts the certificate payload and records deploy events', async () => {
    const imported = await importCertificateForUser(env, env.DB, USER, { certPem: await makeCertificate() })
    await updateSettings(env.DB, USER, { deploy_webhook_url: 'https://hooks.example.com/certhub' })
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await deployOrderCertificate(env, env.DB, USER, imported.order.id)
    expect(result).toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://hooks.example.com/certhub')
    expect(init.method).toBe('POST')
    const payload = JSON.parse(String(init.body)) as { event: string; orderId: string; fullchain: string }
    expect(payload).toMatchObject({ event: 'certificate.issued', orderId: imported.order.id })
    expect(payload.fullchain).toContain('BEGIN CERTIFICATE')
    const row = sqlite.prepare(`SELECT kind FROM development_certhub_events WHERE order_id = ? AND kind LIKE 'deploy.%'`).get(imported.order.id) as { kind: string }
    expect(row.kind).toBe('deploy.sent')
  })

  it('records a failed deployment event without throwing', async () => {
    const imported = await importCertificateForUser(env, env.DB, USER, { certPem: await makeCertificate() })
    await updateSettings(env.DB, USER, { deploy_webhook_url: 'https://hooks.example.com/certhub' })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })))
    const result = await deployOrderCertificate(env, env.DB, USER, imported.order.id)
    expect(result).toEqual({ ok: false, errorCode: 'http_500' })
    const row = sqlite.prepare(`SELECT kind, detail_json FROM development_certhub_events WHERE order_id = ? AND kind = 'deploy.failed'`).get(imported.order.id) as { kind: string; detail_json: string }
    expect(JSON.parse(row.detail_json)).toEqual({ errorCode: 'http_500' })
  })
})