import type { ConnectionMetadataMap } from './connection-metadata'
import { sanitizeConnectionMetadata } from './connection-metadata'

const KDF_ITERATIONS = 210_000
const VAULT_VERSION = 1

export interface ConnectionVaultPayload {
  version: typeof VAULT_VERSION
  exportedAt: number
  metadata: ConnectionMetadataMap
}

interface EncryptedVault {
  version: number
  kdf: 'PBKDF2-SHA256'
  iterations: number
  salt: string
  iv: string
  ciphertext: string
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function subtle(): SubtleCrypto {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('SubtleCryptoUnavailable')
  return crypto.subtle
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await subtle().importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
  return await subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as unknown as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptVault(metadata: ConnectionMetadataMap, password: string): Promise<string> {
  if (password.length < 8) throw new Error('WeakPassword')
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveKey(password, salt, KDF_ITERATIONS)
  const payload: ConnectionVaultPayload = { version: VAULT_VERSION, exportedAt: Date.now(), metadata }
  const plaintext = new TextEncoder().encode(JSON.stringify(payload))
  const encrypted = await subtle().encrypt({ name: 'AES-GCM', iv: iv as unknown as BufferSource }, key, plaintext as unknown as BufferSource)
  const envelope: EncryptedVault = {
    version: VAULT_VERSION,
    kdf: 'PBKDF2-SHA256',
    iterations: KDF_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  }
  return JSON.stringify(envelope)
}

export async function decryptVault(serialized: string, password: string): Promise<ConnectionVaultPayload> {
  let raw: unknown
  try {
    raw = JSON.parse(serialized)
  } catch {
    throw new Error('InvalidVault')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('InvalidVault')
  const envelope = raw as Partial<EncryptedVault>
  if (envelope.version !== VAULT_VERSION || envelope.kdf !== 'PBKDF2-SHA256' || typeof envelope.salt !== 'string' || typeof envelope.iv !== 'string' || typeof envelope.ciphertext !== 'string') {
    throw new Error('InvalidVault')
  }
  const iterations = typeof envelope.iterations === 'number' && Number.isFinite(envelope.iterations)
    ? Math.min(500_000, Math.max(10_000, Math.round(envelope.iterations)))
    : KDF_ITERATIONS
  const key = await deriveKey(password, base64ToBytes(envelope.salt), iterations)
  let decrypted: ArrayBuffer
  try {
    decrypted = await subtle().decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(envelope.iv) as unknown as BufferSource },
      key,
      base64ToBytes(envelope.ciphertext) as unknown as BufferSource,
    )
  } catch {
    throw new Error('WrongPassword')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(decrypted))
  } catch {
    throw new Error('InvalidVault')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('InvalidVault')
  const payload = parsed as Record<string, unknown>
  return {
    version: VAULT_VERSION,
    exportedAt: typeof payload.exportedAt === 'number' && Number.isFinite(payload.exportedAt) ? payload.exportedAt : 0,
    metadata: sanitizeConnectionMetadata(payload.metadata),
  }
}