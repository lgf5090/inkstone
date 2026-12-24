// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { SubjectAlternativeNameExtension, X509CertificateGenerator } from '@peculiar/x509'
import { validateIssuedCertificate } from '../src/worker/development/certhub/crypto/keys'

function toPem(label: string, der: ArrayBuffer): string {
  const base64 = Buffer.from(der).toString('base64').match(/.{1,64}/g)?.join('\n') ?? ''
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`
}

async function makeCertificate(options: { names: string[]; notBefore: Date; notAfter: Date; keys?: CryptoKeyPair }) {
  const keys = options.keys ?? await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const cert = await X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: 'CN=example.com',
    notBefore: options.notBefore,
    notAfter: options.notAfter,
    keys,
    extensions: [
      new SubjectAlternativeNameExtension(options.names.map((value) => ({ type: 'dns' as const, value }))),
    ],
  })
  const privateKeyPem = toPem('PRIVATE KEY', await crypto.subtle.exportKey('pkcs8', keys.privateKey))
  return { pem: cert.toString('pem'), privateKeyPem, keys }
}

const now = Date.now()
const validWindow = { notBefore: new Date(now - 3_600_000), notAfter: new Date(now + 30 * 86_400_000) }

describe('issued certificate validation', () => {
  it('accepts a currently valid certificate covering every requested name and matching the private key', async () => {
    const cert = await makeCertificate({ names: ['example.com', '*.example.com'], ...validWindow })
    const facts = await validateIssuedCertificate(cert.pem, {
      domains: ['example.com', '*.example.com'],
      privateKeyPem: cert.privateKeyPem,
      now,
    })
    expect(facts.domains).toEqual(expect.arrayContaining(['example.com', '*.example.com']))
  })

  it('rejects a certificate whose SAN does not cover a requested domain', async () => {
    const cert = await makeCertificate({ names: ['example.com'], ...validWindow })
    await expect(validateIssuedCertificate(cert.pem, {
      domains: ['example.com', 'other.example.com'],
      privateKeyPem: cert.privateKeyPem,
      now,
    })).rejects.toThrow('certificate_domain_mismatch')
  })

  it('rejects a certificate whose public key does not match the order private key', async () => {
    const cert = await makeCertificate({ names: ['example.com'], ...validWindow })
    const other = await makeCertificate({ names: ['example.com'], ...validWindow })
    await expect(validateIssuedCertificate(cert.pem, {
      domains: ['example.com'],
      privateKeyPem: other.privateKeyPem,
      now,
    })).rejects.toThrow('certificate_key_mismatch')
  })

  it('rejects an expired certificate', async () => {
    const cert = await makeCertificate({
      names: ['example.com'],
      notBefore: new Date(now - 10 * 86_400_000),
      notAfter: new Date(now - 1000),
    })
    await expect(validateIssuedCertificate(cert.pem, {
      domains: ['example.com'],
      privateKeyPem: cert.privateKeyPem,
      now,
    })).rejects.toThrow('certificate_expired')
  })
})