import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { isNavId, type NavCollection, type NavLink } from '@shared/nav/model'
import { NavStore } from './store'
import { hiddenCategories, visibleLinks } from './selectors'

interface CollectionRow {
  user_id: string
  id: string
  slug: string
  title: string
  description: string
  category_id: string
  enabled: number
  created_at: number
  updated_at: number
}

function toCollection(row: CollectionRow): NavCollection {
  return { id: row.id, slug: row.slug, title: row.title, description: row.description, categoryId: row.category_id, enabled: Boolean(row.enabled), createdAt: row.created_at, updatedAt: row.updated_at }
}

export async function listNavCollections(db: D1Database, userId: string): Promise<NavCollection[]> {
  const { results } = await db.prepare('SELECT * FROM nav_collections WHERE user_id = ?1 ORDER BY created_at DESC').bind(userId).all<CollectionRow>()
  return results.map(toCollection)
}

export async function saveNavCollection(db: D1Database, userId: string, input: Omit<NavCollection, 'id' | 'createdAt' | 'updatedAt'>, id?: string): Promise<NavCollection> {
  if (id && !isNavId(id)) throw ApiError.badRequest('Invalid collection id')
  const existing = id ? await db.prepare('SELECT id FROM nav_collections WHERE user_id = ?1 AND id = ?2').bind(userId, id).first() : null
  if (id && !existing) throw ApiError.notFound('Collection not found')
  const slugTaken = await db.prepare('SELECT id FROM nav_collections WHERE slug = ?1 AND id <> ?2').bind(input.slug, id ?? '').first()
  if (slugTaken) throw ApiError.conflict('Collection address already exists')
  const collectionId = id ?? newId()
  const now = Date.now()
  await db.prepare(`INSERT INTO nav_collections (user_id, id, slug, title, description, category_id, enabled, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
    ON CONFLICT(user_id, id) DO UPDATE SET slug = excluded.slug, title = excluded.title, description = excluded.description, category_id = excluded.category_id, enabled = excluded.enabled, updated_at = excluded.updated_at`)
    .bind(userId, collectionId, input.slug, input.title, input.description, input.categoryId, input.enabled ? 1 : 0, now).run()
  const row = await db.prepare('SELECT * FROM nav_collections WHERE user_id = ?1 AND id = ?2').bind(userId, collectionId).first<CollectionRow>()
  if (!row) throw new Error('Collection was not saved')
  return toCollection(row)
}

export async function deleteNavCollection(db: D1Database, userId: string, id: string): Promise<void> {
  if (!isNavId(id)) throw ApiError.badRequest('Invalid collection id')
  await db.prepare('DELETE FROM nav_collections WHERE user_id = ?1 AND id = ?2').bind(userId, id).run()
}

export async function findPublicNavCollection(db: D1Database, slug: string): Promise<{ collection: NavCollection; links: NavLink[] } | null> {
  const row = await db.prepare('SELECT * FROM nav_collections WHERE slug = ?1 AND enabled = 1').bind(slug).first<CollectionRow>()
  if (!row) return null
  const collection = toCollection(row)
  const nav = new NavStore(db, row.user_id)
  const categories = await nav.categories()
  const hidden = hiddenCategories(categories, new Set())
  if (hidden.has(collection.categoryId)) return null
  const links = visibleLinks(await nav.links(), categories, new Set()).filter((link) => link.categoryId === collection.categoryId)
  return { collection, links }
}
