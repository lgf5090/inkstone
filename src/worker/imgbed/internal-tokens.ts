import { timingSafeEqual, toBase64Url, utf8 } from '../lib/encoding'
import { getSecretRow } from './store'

interface StoredSigningKey { key: string }

const keyCache = new WeakMap<D1Database, Map<string, Promise<CryptoKey>>>()

async function loadSigningKey(db: D1Database, rowKey: string): Promise<CryptoKey> {
  const existing = await getSecretRow<StoredSigningKey>(db, rowKey)
  let encoded = typeof existing?.key === 'string' && existing.key ? existing.key : ''
  if (!encoded) {
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    encoded = toBase64Url(bytes)
    await db.prepare(
      `INSERT OR IGNORE INTO imgbed_settings (key, value, updated_at) VALUES (?1, ?2, ?3)`,
    ).bind(rowKey, JSON.stringify({ key: encoded }), Date.now()).run()
    const stored = await getSecretRow<StoredSigningKey>(db, rowKey)
    if (!stored?.key) throw new Error('imgbed_signing_key_unavailable')
    encoded = stored.key
  }
  const raw = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(encoded.length / 4) * 4, '=')), (char) => char.charCodeAt(0))
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

async function getSigningKey(db: D1Database, rowKey: string): Promise<CryptoKey> {
  let perDb = keyCache.get(db)
  if (!perDb) {
    perDb = new Map()
    keyCache.set(db, perDb)
  }
  const cached = perDb.get(rowKey)
  if (cached) return cached
  const pending = loadSigningKey(db, rowKey).catch((error) => {
    perDb!.delete(rowKey)
    throw error
  })
  perDb.set(rowKey, pending)
  return pending
}

async function signatureFor(db: D1Database, rowKey: string, value: string, expiresAt: number): Promise<string> {
  const key = await getSigningKey(db, rowKey)
  const digest = await crypto.subtle.sign('HMAC', key, utf8(`${rowKey}\n${value}\n${expiresAt}`))
  return toBase64Url(digest)
}

export async function signInternalToken(db: D1Database, rowKey: string, value: string, expiresAt: number): Promise<string> {
  const signature = await signatureFor(db, rowKey, value, expiresAt)
  return `${expiresAt}.${signature}`
}

export async function verifyInternalToken(db: D1Database, rowKey: string, value: string, token: string | null | undefined): Promise<boolean> {
  if (!token) return false
  const separator = token.indexOf('.')
  if (separator <= 0) return false
  const expiresText = token.slice(0, separator)
  if (!/^\d+$/.test(expiresText)) return false
  const expiresAt = Number(expiresText)
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return false
  const expected = await signatureFor(db, rowKey, value, expiresAt)
  return timingSafeEqual(token.slice(separator + 1), expected)
}