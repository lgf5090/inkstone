/** HMAC tokens for explicit public playlist streaming, bound to slug + track + share version. */
const TOKEN_TTL_MS = 2 * 60 * 60 * 1000

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(value: string): Uint8Array | null {
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
    const binary = atob(padded)
    const out = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
    return out
  } catch {
    return null
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
}

function payloadOf(slug: string, trackId: string, shareVersion: number, expiresAt: number): string {
  return `${slug}:${trackId}:${shareVersion}:${expiresAt}`
}

export async function signShareStreamToken(
  secret: string,
  slug: string,
  trackId: string,
  shareVersion: number,
  now = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  const expiresAt = now + TOKEN_TTL_MS
  const signature = await crypto.subtle.sign(
    'HMAC',
    await hmacKey(secret),
    new TextEncoder().encode(payloadOf(slug, trackId, shareVersion, expiresAt)),
  )
  return { token: `${expiresAt}.${base64Url(new Uint8Array(signature))}`, expiresAt }
}

export async function verifyShareStreamToken(
  secret: string,
  token: string,
  slug: string,
  trackId: string,
  shareVersion: number,
  now = Date.now(),
): Promise<boolean> {
  const dot = token.indexOf('.')
  if (dot <= 0) return false
  const expiresAt = Number(token.slice(0, dot))
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false
  const signature = fromBase64Url(token.slice(dot + 1))
  if (!signature) return false
  try {
    return await crypto.subtle.verify(
      'HMAC',
      await hmacKey(secret),
      signature as unknown as BufferSource,
      new TextEncoder().encode(payloadOf(slug, trackId, shareVersion, expiresAt)),
    )
  } catch {
    return false
  }
}
