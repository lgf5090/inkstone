import type { D1Database } from '@cloudflare/workers-types'
import { newId } from '../../lib/id'
import { sha256Hex } from '../../lib/encoding'

export interface IconTokenSummary {
  id: string
  name: string
  prefix: string
  lastUsedAt: number | null
  createdAt: number
  revokedAt: number | null
}

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes)
  crypto.getRandomValues(buffer)
  return [...buffer].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function iconTokenFromAuthorization(header: string | undefined): string | null {
  const match = /^Bearer\s+(icn_[a-f0-9]{40})$/i.exec((header ?? '').trim())
  return match ? match[1]!.toLowerCase() : null
}

export async function createIconToken(db: D1Database, userId: string, name: string): Promise<{ token: string; summary: IconTokenSummary }> {
  const token = `icn_${randomHex(20)}`
  const id = newId()
  const now = Date.now()
  const label = name.trim().slice(0, 80) || 'CLI token'
  await db.prepare(
    `INSERT INTO development_icons_tokens (user_id, id, name, token_prefix, token_hash, last_used_at, created_at, revoked_at)
     VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, NULL)`,
  ).bind(userId, id, label, `${token.slice(0, 10)}…`, await sha256Hex(token), now).run()
  return { token, summary: { id, name: label, prefix: `${token.slice(0, 10)}…`, lastUsedAt: null, createdAt: now, revokedAt: null } }
}

export async function listIconTokens(db: D1Database, userId: string): Promise<IconTokenSummary[]> {
  const { results } = await db.prepare(
    `SELECT id, name, token_prefix, last_used_at, created_at, revoked_at
       FROM development_icons_tokens WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT 100`,
  ).bind(userId).all<{ id: string; name: string; token_prefix: string; last_used_at: number | null; created_at: number; revoked_at: number | null }>()
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }))
}

export async function revokeIconToken(db: D1Database, userId: string, id: string): Promise<void> {
  await db.prepare(`UPDATE development_icons_tokens SET revoked_at = ?3 WHERE user_id = ?1 AND id = ?2 AND revoked_at IS NULL`)
    .bind(userId, id, Date.now()).run()
}

export async function resolveIconToken(db: D1Database, token: string): Promise<string | null> {
  const hash = await sha256Hex(token)
  const row = await db.prepare(
    `SELECT user_id, id FROM development_icons_tokens WHERE token_hash = ?1 AND revoked_at IS NULL`,
  ).bind(hash).first<{ user_id: string; id: string }>()
  if (!row) return null
  await db.prepare(`UPDATE development_icons_tokens SET last_used_at = ?3 WHERE user_id = ?1 AND id = ?2`)
    .bind(row.user_id, row.id, Date.now()).run()
  return row.user_id
}