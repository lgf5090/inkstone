import type { MusicSmartPlaylist, SmartPlaylistRulesV2 } from '@shared/music/model'
import { normalizeSmartPlaylistRulesInput, SmartPlaylistRulesValidationError } from '@shared/music/smart-playlist-rules'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'

interface SmartPlaylistRow {
  id: string
  name: string
  rules_json: string
  created_at: number
  updated_at: number
}

export const MAX_SMART_PLAYLIST_DEFS = 200

export function normalizeSmartPlaylistRules(input: unknown): SmartPlaylistRulesV2 {
  try {
    return normalizeSmartPlaylistRulesInput(input)
  } catch (error) {
    if (error instanceof SmartPlaylistRulesValidationError) throw ApiError.badRequest('Invalid smart playlist rules')
    throw error
  }
}

function rowToPlaylist(row: SmartPlaylistRow): MusicSmartPlaylist {
  let rules: unknown
  try {
    rules = JSON.parse(row.rules_json)
  } catch (error) {
    throw new Error('Stored smart playlist rules are not valid JSON', { cause: error })
  }
  return {
    id: row.id,
    name: row.name,
    rules: normalizeSmartPlaylistRules(rules),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export class MusicSmartPlaylistStore {
  constructor(private readonly db: D1Database, private readonly userId: string) {}

  async list(limit = MAX_SMART_PLAYLIST_DEFS): Promise<MusicSmartPlaylist[]> {
    const safeLimit = Math.min(MAX_SMART_PLAYLIST_DEFS, Math.max(1, Math.trunc(limit)))
    const { results } = await this.db.prepare(
      `SELECT id, name, rules_json, created_at, updated_at FROM music_smart_playlist
        WHERE user_id = ?1 ORDER BY updated_at DESC, id DESC LIMIT ?2`,
    ).bind(this.userId, safeLimit).all<SmartPlaylistRow>()
    return results.map(rowToPlaylist)
  }

  async create(input: { name: string; rules: unknown }): Promise<MusicSmartPlaylist> {
    const name = input.name.trim().slice(0, 200)
    if (!name) throw ApiError.badRequest('A playlist name is required')
    const id = newId()
    const now = Date.now()
    const rules = normalizeSmartPlaylistRules(input.rules)
    await this.db.prepare(
      `INSERT INTO music_smart_playlist (user_id, id, name, rules_json, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
    ).bind(this.userId, id, name, JSON.stringify(rules), now).run()
    return { id, name, rules, createdAt: now, updatedAt: now }
  }

  async update(id: string, patch: { name?: string; rules?: unknown }): Promise<MusicSmartPlaylist | null> {
    const current = await this.get(id)
    if (!current) return null
    const name = patch.name === undefined ? current.name : patch.name.trim().slice(0, 200)
    if (!name) throw ApiError.badRequest('A playlist name is required')
    const rules = patch.rules === undefined ? current.rules : normalizeSmartPlaylistRules(patch.rules)
    const updatedAt = Date.now()
    await this.db.prepare(
      `UPDATE music_smart_playlist SET name = ?1, rules_json = ?2, updated_at = ?3 WHERE user_id = ?4 AND id = ?5`,
    ).bind(name, JSON.stringify(rules), updatedAt, this.userId, id).run()
    return { id, name, rules, createdAt: current.createdAt, updatedAt }
  }

  async get(id: string): Promise<MusicSmartPlaylist | null> {
    const row = await this.db.prepare(
      `SELECT id, name, rules_json, created_at, updated_at FROM music_smart_playlist WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<SmartPlaylistRow>()
    return row ? rowToPlaylist(row) : null
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db.prepare(`DELETE FROM music_smart_playlist WHERE user_id = ?1 AND id = ?2`)
      .bind(this.userId, id).run()
    return result.meta.changes > 0
  }
}
