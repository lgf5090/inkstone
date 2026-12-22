/**
 * Source override and subscription rows used by provider resolution and discovery.
 *
 * Each function takes the owning `MusicStoreContext` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicSourceOverride, MusicSubscription } from '@shared/music/model'
import { MusicSubscriptionStore } from '../subscription-store'
import type { MusicSourceOverrideInput, MusicSubscriptionInput, MusicSubscriptionPatch, SourceOverrideRow } from '../store-shared'

export async function saveSourceOverride(store: MusicStoreContext, input: MusicSourceOverrideInput): Promise<MusicSourceOverride> {
  const config = input.config ?? {}
  const updatedAt = Date.now()
  const json = JSON.stringify(config)
  await store.db.prepare(
    `INSERT INTO music_source_override (user_id, track_key, source, config, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT(user_id, track_key) DO UPDATE SET
       source = excluded.source, config = excluded.config, updated_at = excluded.updated_at`,
  ).bind(store.userId, input.trackKey, input.source, json, updatedAt).run()
  return { trackKey: input.trackKey, source: input.source, config, updatedAt }
}

export async function getSourceOverride(store: MusicStoreContext, trackKey: string): Promise<MusicSourceOverride | null> {
  const row = await store.db.prepare(
    `SELECT user_id, track_key, source, config, updated_at
       FROM music_source_override WHERE user_id = ?1 AND track_key = ?2`,
  ).bind(store.userId, trackKey).first<SourceOverrideRow>()
  return row ? store.toSourceOverride(row) : null
}

export async function listSourceOverrides(store: MusicStoreContext): Promise<MusicSourceOverride[]> {
  const { results } = await store.db.prepare(
    `SELECT user_id, track_key, source, config, updated_at
       FROM music_source_override WHERE user_id = ?1 ORDER BY updated_at DESC, track_key`,
  ).bind(store.userId).all<SourceOverrideRow>()
  return results.map((row) => store.toSourceOverride(row))
}

export async function deleteSourceOverride(store: MusicStoreContext, trackKey: string): Promise<boolean> {
  const result = await store.db.prepare(
    `DELETE FROM music_source_override WHERE user_id = ?1 AND track_key = ?2`,
  ).bind(store.userId, trackKey).run()
  return (result.meta.changes ?? 0) > 0
}

export async function createSubscription(store: MusicStoreContext, input: MusicSubscriptionInput): Promise<MusicSubscription> {
  return new MusicSubscriptionStore(store.db, store.userId).create(input)
}

export async function listSubscriptions(store: MusicStoreContext): Promise<MusicSubscription[]> {
  return new MusicSubscriptionStore(store.db, store.userId).list()
}

export async function getSubscription(store: MusicStoreContext, id: string): Promise<MusicSubscription | null> {
  return new MusicSubscriptionStore(store.db, store.userId).get(id)
}

export async function updateSubscription(store: MusicStoreContext, id: string, patch: MusicSubscriptionPatch): Promise<MusicSubscription | null> {
  return new MusicSubscriptionStore(store.db, store.userId).update(id, patch)
}

export async function deleteSubscription(store: MusicStoreContext, id: string): Promise<boolean> {
  return new MusicSubscriptionStore(store.db, store.userId).delete(id)
}
