import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SubjectAlternativeNameExtension, X509CertificateGenerator } from '@peculiar/x509'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { importCertificateForUser } from '../src/worker/development/certhub/import'
import { newId } from '../src/worker/lib/id'
import type { AppBindings } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'

const USER = newId()
const now = Date.now()
let sqlite: DatabaseSync
let env: AppBindings['Bindings']
let files: ReturnType<typeof testR2Bucket>

async function makeCertificate(notBefore: Date, notAfter: Date): Promise<string> {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const cert = await X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: 'CN=example.com',
    notBefore,
    notAfter,
    keys,
    extensions: [
      new SubjectAlternativeNameExtension([
        { type: 'dns', value: 'example.com' },
        { type: 'dns', value: '*.example.com' },
        { type: 'dns', value: 'www.example.com' },
      ]),
    ],
  })
  return cert.toString('pem')
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  files = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: files })
})

afterEach(() => sqlite.close())

describe('certificate import', () => {
  it('imports a PEM certificate into inventory without automatic renewal', async () => {
    const pem = await makeCertificate(new Date(now - 3_600_000), new Date(now + 30 * 86_400_000))
    const result = await importCertificateForUser(env, env.DB, USER, { certPem: pem, tags: ['Legacy', 'legacy'], note: 'migrated' })
    expect(result.order).toMatchObject({
      status: 'issued',
      source: 'import',
      autoRenew: false,
      tags: ['Legacy'],
      note: 'migrated',
      certNotAfter: expect.any(Number),
      domains: expect.arrayContaining([
        expect.objectContaining({ fqdn: 'example.com', primary: true }),
        expect.objectContaining({ fqdn: 'www.example.com' }),
      ]),
    })
    expect(files.objects.size).toBeGreaterThan(0)
    const event = sqlite.prepare(`SELECT kind FROM development_certhub_events WHERE order_id = ?`).get(result.order.id) as { kind: string }
    expect(event.kind).toBe('order.imported')
  })

  it('rejects expired certificates and invalid PEM input', async () => {
    const expired = await makeCertificate(new Date(now - 10 * 86_400_000), new Date(now - 86_400_000))
    await expect(importCertificateForUser(env, env.DB, USER, { certPem: expired })).rejects.toMatchObject({ status: 400 })
    await expect(importCertificateForUser(env, env.DB, USER, { certPem: 'not a certificate' })).rejects.toMatchObject({ status: 400 })
  })
})