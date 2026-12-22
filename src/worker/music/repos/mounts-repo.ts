/**
 * Cloud mount rows and their encrypted secret column; listing, creation and updates.
 *
 * Each function takes the owning `MusicStoreContext` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicMount } from '@shared/music/model'
import { newId } from '../../lib/id'
import { toMount } from '../store-shared'
import type { MusicMountInput, MusicMountPatch, MountRow } from '../store-shared'

export async function listMounts(store: MusicStoreContext): Promise<MusicMount[]> {
  const { results } = await store.db.prepare(
    `SELECT user_id, id, kind, name, base_url, root_path, secret, status, created_at, updated_at
       FROM music_mount WHERE user_id = ?1 ORDER BY created_at, id`,
  ).bind(store.userId).all<MountRow>()
  return results.map(toMount)
}

export async function getMount(store: MusicStoreContext, id: string): Promise<MusicMount | null> {
  const row = await store.mountRow(id)
  return row ? toMount(row) : null
}

export async function getMountSecret(store: MusicStoreContext, id: string): Promise<string | null> {
  const row = await store.db.prepare(
    `SELECT secret FROM music_mount WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id).first<{ secret: string }>()
  return row ? row.secret : null
}

export async function createMount(store: MusicStoreContext, input: MusicMountInput, id = newId()): Promise<MusicMount> {
  const now = Date.now()
  await store.db.prepare(
    `INSERT INTO music_mount
       (user_id, id, kind, name, base_url, root_path, secret, status, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`,
  ).bind(
    store.userId,
    id,
    input.kind ?? 'alist',
    input.name,
    input.baseUrl,
    input.rootPath ?? '/',
    input.secret ?? '',
    input.status ?? 'active',
    now,
  ).run()
  const created = await store.getMount(id)
  if (!created) throw new Error('music_mount_insert_failed')
  return created
}

export async function updateMount(store: MusicStoreContext, id: string, patch: MusicMountPatch): Promise<MusicMount | null> {
  const result = await store.db.prepare(
    `UPDATE music_mount SET
       name = COALESCE(?3, name),
       base_url = COALESCE(?4, base_url),
       root_path = COALESCE(?5, root_path),
       secret = COALESCE(?6, secret),
       status = COALESCE(?7, status),
       updated_at = ?8
     WHERE user_id = ?1 AND id = ?2`,
  ).bind(
    store.userId,
    id,
    patch.name ?? null,
    patch.baseUrl ?? null,
    patch.rootPath ?? null,
    patch.secret ?? null,
    patch.status ?? null,
    Date.now(),
  ).run()
  if (!(result.meta.changes ?? 0)) return null
  return store.getMount(id)
}

export async function deleteMount(store: MusicStoreContext, id: string): Promise<boolean> {
  const result = await store.db.prepare(
    `DELETE FROM music_mount WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id).run()
  return (result.meta.changes ?? 0) > 0
}
