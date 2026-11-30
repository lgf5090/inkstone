import type { MusicSubscription } from '@shared/music/model'
import { newId } from '../lib/id'

interface SubscriptionRow {
  user_id: string
  id: string
  kind: string
  provider_id: string
  name: string
  cover_url: string
  created_at: number
}

function toSubscription(row: SubscriptionRow): MusicSubscription {
  return {
    id: row.id,
    kind: row.kind as MusicSubscription['kind'],
    providerId: row.provider_id,
    name: row.name,
    coverUrl: row.cover_url,
    createdAt: row.created_at,
  }
}

export class MusicSubscriptionStore {
  constructor(private readonly db: D1Database, private readonly userId: string) {}

  async create(input: { kind: MusicSubscription['kind']; providerId: string; name: string; coverUrl?: string }): Promise<MusicSubscription> {
    const id = newId()
    await this.db.prepare(
      `INSERT INTO music_subscription (user_id, id, kind, provider_id, name, cover_url, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT(user_id, kind, provider_id) DO UPDATE SET
         name = excluded.name, cover_url = excluded.cover_url`,
    ).bind(this.userId, id, input.kind, input.providerId, input.name, input.coverUrl ?? '', Date.now()).run()
    const row = await this.db.prepare(
      `SELECT user_id, id, kind, provider_id, name, cover_url, created_at
         FROM music_subscription WHERE user_id = ?1 AND kind = ?2 AND provider_id = ?3`,
    ).bind(this.userId, input.kind, input.providerId).first<SubscriptionRow>()
    if (!row) throw new Error('music_subscription_upsert_failed')
    return toSubscription(row)
  }

  async list(): Promise<MusicSubscription[]> {
    const { results } = await this.db.prepare(
      `SELECT user_id, id, kind, provider_id, name, cover_url, created_at
         FROM music_subscription WHERE user_id = ?1 ORDER BY created_at DESC, id DESC`,
    ).bind(this.userId).all<SubscriptionRow>()
    return results.map(toSubscription)
  }

  async get(id: string): Promise<MusicSubscription | null> {
    const row = await this.db.prepare(
      `SELECT user_id, id, kind, provider_id, name, cover_url, created_at
         FROM music_subscription WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<SubscriptionRow>()
    return row ? toSubscription(row) : null
  }

  async update(id: string, patch: { name?: string; coverUrl?: string }): Promise<MusicSubscription | null> {
    const result = await this.db.prepare(
      `UPDATE music_subscription SET
         name = COALESCE(?3, name),
         cover_url = COALESCE(?4, cover_url)
       WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id, patch.name ?? null, patch.coverUrl ?? null).run()
    if (!(result.meta.changes ?? 0)) return null
    return this.get(id)
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db.prepare('DELETE FROM music_subscription WHERE user_id = ?1 AND id = ?2')
      .bind(this.userId, id).run()
    return (result.meta.changes ?? 0) > 0
  }
}
