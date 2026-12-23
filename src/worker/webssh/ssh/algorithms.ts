// Derived from EdgeSSH 2026-11 snapshot (Apache-2.0) src/ssh/algorithms.ts, with Inkstone adaptations.
// The negotiated algorithm set is deliberately narrow: only suites Workers WebCrypto can implement.
//
// Supported-server matrix (and failure hints for older servers):
//   key exchange : curve25519-sha256 (preferred), ecdh-sha2-nistp256, strict-kex extension
//   ciphers      : aes128/192/256-gcm@openssh.com, aes128/192/256-ctr
//   MACs         : hmac-sha2-256, hmac-sha2-512 (AEAD ciphers ignore the MAC)
//   host keys    : ssh-ed25519, ecdsa-sha2-nistp256/384/521, rsa-sha2-512/256 (SHA-1 ssh-rsa rejected)
//   auth         : password, keyboard-interactive (single password prompt), publickey
//   public keys  : ssh-ed25519, ecdsa-sha2-nistp256/384/521, rsa-sha2-256/512
//   compression  : none
// A server that only offers diffie-hellman-group14/group-exchange, chacha20-poly1305, hmac-sha1,
// ssh-rsa/SHA-1 signatures, 3des or zlib compression will fail negotiation; enable one of the suites
// above (OpenSSH 7.2+ defaults already include curve25519-sha256 and aes*-ctr, 8.8+ adds sntrup only).

export const KEX_ALGORITHM_CURVE25519_SHA256 = 'curve25519-sha256'
export const KEX_ALGORITHM_ECDH_NISTP256 = 'ecdh-sha2-nistp256'

export const SUPPORTED_KEX_ALGORITHMS = [
  KEX_ALGORITHM_CURVE25519_SHA256,
  KEX_ALGORITHM_ECDH_NISTP256,
]

export const SUPPORTED_ENCRYPTION_ALGORITHMS = [
  'aes128-gcm@openssh.com',
  'aes256-gcm@openssh.com',
  'aes128-ctr',
  'aes192-ctr',
  'aes256-ctr',
]

export const SUPPORTED_MAC_ALGORITHMS = [
  'hmac-sha2-256',
  'hmac-sha2-512',
]

export interface CipherSpec {
  mode: 'gcm' | 'ctr'
  blockSize: number
  ivLength: number
  keyLength: number
  aead: boolean
}

export interface MacSpec {
  length: number
  keyLength: number
}

const CIPHER_SPECS: Record<string, CipherSpec> = {
  'aes256-gcm@openssh.com': { mode: 'gcm', blockSize: 16, ivLength: 12, keyLength: 32, aead: true },
  'aes128-gcm@openssh.com': { mode: 'gcm', blockSize: 16, ivLength: 12, keyLength: 16, aead: true },
  'aes256-ctr': { mode: 'ctr', blockSize: 16, ivLength: 16, keyLength: 32, aead: false },
  'aes192-ctr': { mode: 'ctr', blockSize: 16, ivLength: 16, keyLength: 24, aead: false },
  'aes128-ctr': { mode: 'ctr', blockSize: 16, ivLength: 16, keyLength: 16, aead: false },
}

const MAC_SPECS: Record<string, MacSpec> = {
  none: { length: 0, keyLength: 32 },
  'hmac-sha2-256': { length: 32, keyLength: 32 },
  'hmac-sha2-512': { length: 64, keyLength: 64 },
}

export function isCurve25519KEXAlgorithm(algorithm: string): boolean {
  return algorithm === KEX_ALGORITHM_CURVE25519_SHA256
}

export function getCipherSpec(algorithm: string): CipherSpec {
  const spec = CIPHER_SPECS[algorithm]
  if (!spec) throw new Error(`Unsupported cipher: ${algorithm}`)
  return spec
}

export function getMacSpec(algorithm: string): MacSpec {
  const spec = MAC_SPECS[algorithm]
  if (!spec) throw new Error(`Unsupported MAC algorithm: ${algorithm}`)
  return spec
}
