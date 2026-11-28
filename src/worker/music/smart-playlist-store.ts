import type { MusicSmartPlaylist, MusicSmartPlaylistRules } from '@shared/music/model'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'

interface SmartPlaylistRow {
  id: string
  name: string
  rules_json: string
  created_at: number
  updated_at: number
}

const SOURCES = ['all', 'upload', 'download', 'webdav', 'alist'] as const
const SORTS = ['recent', 'title', 'duration'] as const

export function normalizeSmartPlaylistRules(input: unknown): MusicSmartPlaylistRules {
  const value = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  return {
    query: typeof value.query === 'string' ? value.query.trim().slice(0, 200) : '',
    source: SOURCES.includes(value.source as typeof SOURCES[number]) ? value.source as MusicSmartPlaylistRules['source'] : 'all',
    favoritesOnly: value.favoritesOnly === true,
    sort: SORTS.includes(value.sort as typeof SORTS[number]) ? value.sort as MusicSmartPlaylistRules['sort'] : 'recent',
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

  async list(): Promise<MusicSmartPlaylist[]> {
    const { results } = await this.db.prepare(
      `SELECT id, name, rules_json, created_at, updated_at FROM music_smart_playlist
        WHERE user_id = ?1 ORDER BY updated_at DESC, id DESC`,
    ).bind(this.userId).all<SmartPlaylistRow>()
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
