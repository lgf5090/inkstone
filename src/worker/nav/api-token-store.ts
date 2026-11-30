import { newId } from '../lib/id'
import { sha256Hex } from '../lib/encoding'

export interface NavApiTokenRow {
  id: string
  name: string
  created_at: number
  last_used_at: number | null
}

export async function listNavApiTokens(db: D1Database, userId: string): Promise<NavApiTokenRow[]> {
  const { results } = await db.prepare('SELECT id, name, created_at, last_used_at FROM nav_api_tokens WHERE user_id = ?1 ORDER BY created_at DESC')
    .bind(userId).all<NavApiTokenRow>()
  return results
}

export async function createNavApiToken(db: D1Database, userId: string, name: string): Promise<{ token: string; tokenInfo: NavApiTokenRow }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const token = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  const tokenInfo: NavApiTokenRow = { id: newId(), name, created_at: Date.now(), last_used_at: null }
  await db.prepare('INSERT INTO nav_api_tokens (user_id, id, name, token_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(userId, tokenInfo.id, name, await sha256Hex(token), tokenInfo.created_at).run()
  return { token, tokenInfo }
}

export async function revokeNavApiToken(db: D1Database, userId: string, id: string): Promise<void> {
  await db.prepare('DELETE FROM nav_api_tokens WHERE user_id = ?1 AND id = ?2').bind(userId, id).run()
}

export async function findNavApiToken(db: D1Database, hash: string): Promise<{ user_id: string; id: string } | null> {
  return await db.prepare('SELECT user_id, id FROM nav_api_tokens WHERE token_hash = ?1').bind(hash).first<{ user_id: string; id: string }>()
}

export async function touchNavApiToken(db: D1Database, userId: string, id: string): Promise<void> {
  await db.prepare('UPDATE nav_api_tokens SET last_used_at = ?1 WHERE user_id = ?2 AND id = ?3').bind(Date.now(), userId, id).run()
}
