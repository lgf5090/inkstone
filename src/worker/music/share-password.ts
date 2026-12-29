/** PBKDF2-SHA256 hashing for optional public playlist share passwords. */
const ITERATIONS = 100_000
const KEY_LENGTH = 32

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function hexToBytes(value: string): Uint8Array | null {
  if (value.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(value)) return null
  const out = new Uint8Array(value.length / 2)
  for (let index = 0; index < out.length; index += 1) out[index] = parseInt(value.slice(index * 2, index * 2 + 2), 16)
  return out
}

function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) diff |= left[index]! ^ right[index]!
  return diff === 0
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as unknown as BufferSource, iterations, hash: 'SHA-256' },
    keyMaterial,
    KEY_LENGTH * 8,
  )
  return new Uint8Array(bits)
}

export async function hashSharePassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const hash = await derive(password, salt, ITERATIONS)
  return `pbkdf2$${ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(hash)}`
}

export async function verifySharePassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false
  const iterations = Number(parts[1])
  const salt = hexToBytes(parts[2] ?? '')
  const expected = hexToBytes(parts[3] ?? '')
  if (!Number.isSafeInteger(iterations) || iterations < 10_000 || iterations > 1_000_000 || !salt || !expected) return false
  const actual = await derive(password, salt, iterations)
  return timingSafeEqual(actual, expected)
}
