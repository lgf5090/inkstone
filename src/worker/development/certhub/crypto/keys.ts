import * as acme from 'acme-client'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { X509Certificate } from '@peculiar/x509'
import { sha256Hex } from '../../../lib/encoding'
import type { CerthubKeyAlgorithm, CerthubSubject } from '@shared/development/certhub/types'

export interface CertificateFacts {
  notBefore: number
  notAfter: number
  issuer: string
  serialNumber: string
  fingerprint: string
  domains: string[]
}

export async function generateKey(algorithm: CerthubKeyAlgorithm): Promise<string> {
  if (algorithm === 'rsa2048') return String(await acme.crypto.createPrivateRsaKey(2048))
  if (algorithm === 'eccp256') return String(await acme.crypto.createPrivateEcdsaKey('P-256'))
  return String(await acme.crypto.createPrivateEcdsaKey('P-384'))
}

export async function createCsr(
  privateKeyPem: string,
  names: string[],
  subject: CerthubSubject,
): Promise<string> {
  const [key, csr] = await acme.crypto.createCsr({
    commonName: names[0],
    altNames: names,
    ...(subject.country ? { country: subject.country } : {}),
    ...(subject.state ? { state: subject.state } : {}),
    ...(subject.locality ? { locality: subject.locality } : {}),
    ...(subject.organization ? { organization: subject.organization } : {}),
    ...(subject.organizationUnit ? { organizationUnit: subject.organizationUnit } : {}),
  }, privateKeyPem)
  if (!String(key).includes('BEGIN')) throw new Error('csr_key_missing')
  return String(csr)
}

export async function parseCertificate(fullchainPem: string): Promise<CertificateFacts> {
  const leafPem = fullchainPem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)?.[0]
  if (!leafPem) throw new Error('certificate_pem_invalid')
  const cert = new X509Certificate(leafPem)
  const raw = new Uint8Array(cert.rawData)
  const infos = await acme.crypto.readCertificateInfo(leafPem)
  return {
    notBefore: infos.notBefore.getTime(),
    notAfter: infos.notAfter.getTime(),
    issuer: String(cert.issuer),
    serialNumber: cert.serialNumber,
    fingerprint: await sha256Hex(raw),
    domains: infos.domains.altNames.length > 0
      ? infos.domains.altNames
      : [infos.domains.commonName],
  }
}

const CLOCK_SKEW_MS = 5 * 60_000

function normalizeIdentifier(name: string): string {
  return name.trim().toLowerCase().replace(/\.$/, '')
}

function publicKeyFingerprint(key: Uint8Array | ArrayBuffer): Promise<string> {
  return sha256Hex(new Uint8Array(key))
}

export async function validateIssuedCertificate(
  fullchainPem: string,
  expected: { domains: string[]; privateKeyPem: string; now?: number },
): Promise<CertificateFacts> {
  const facts = await parseCertificate(fullchainPem)
  const nowMs = expected.now ?? Date.now()
  if (facts.notAfter <= nowMs) throw new Error('certificate_expired')
  if (facts.notBefore > nowMs + CLOCK_SKEW_MS) throw new Error('certificate_not_yet_valid')
  const covered = new Set(facts.domains.map(normalizeIdentifier))
  for (const name of expected.domains) {
    if (!covered.has(normalizeIdentifier(name))) throw new Error('certificate_domain_mismatch')
  }
  const blocks = fullchainPem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? []
  const leaf = new X509Certificate(blocks[0])
  const certKeyPrint = await publicKeyFingerprint(leaf.publicKey.rawData)
  const localKeyPrint = await publicKeyFingerprint(
    createPublicKey(createPrivateKey(expected.privateKeyPem)).export({ type: 'spki', format: 'der' }),
  )
  if (certKeyPrint !== localKeyPrint) throw new Error('certificate_key_mismatch')
  if (blocks.length > 1) {
    const issuer = new X509Certificate(blocks[1])
    if (String(leaf.issuer) !== String(issuer.subject)) throw new Error('certificate_chain_mismatch')
    if (!(await leaf.verify({ publicKey: issuer.publicKey }))) throw new Error('certificate_chain_invalid')
  }
  return facts
}
