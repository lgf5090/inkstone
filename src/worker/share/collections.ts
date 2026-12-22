import { LIMITS } from '@shared/constants'
import type { ShareCollection } from '@shared/share-hub'

import { ApiError } from '../lib/errors'
import { isValidId, newId, newSlug } from '../lib/id'

import type { ShareCollectionKind, CollectionMemberRow, CollectionCursor, ShareCollectionRow, ShareCollectionPolicy, ShareCollectionCreate } from './collections-support'
import { MAX_MANUAL_COLLECTION_MEMBERS, isCollectionMemberSort, STATEMENT_CHUNK, collectionTargetType, collectionTargetRecord, collectionScope, manualTargetValue, collectionMembersStatement, collectionMemberCountStatement, manualCollectionMembersStatement, manualCollectionCountStatement, collectionTargetName, collectionTargetNameJoin, collectionTargetNameSelect, COLLECTION_COLUMNS, COLLECTION_COLUMNS_ALIASED } from './collections-support'
export * from './collections-support'

export class ShareCollectionStore {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  /** Every collection of this account, newest first, each beside the live name of its target. */
  async listRows(): Promise<ShareCollectionRow[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${COLLECTION_COLUMNS_ALIASED},
                ${collectionTargetNameSelect()} AS target_name
           FROM share_collections c ${collectionTargetNameJoin()}
          WHERE c.user_id = ?1
          ORDER BY c.created_at DESC, c.id DESC`,
      )
      .bind(this.userId)
      .all<ShareCollectionRow>()
    return results ?? []
  }

  /** One of this account's collections; a foreign or missing id reads as nothing at all. */
  async byId(id: string): Promise<ShareCollectionRow | null> {
    const row = await this.db
      .prepare(`SELECT ${COLLECTION_COLUMNS} FROM share_collections WHERE id = ?1 AND user_id = ?2`)
      .bind(id, this.userId)
      .first<ShareCollectionRow>()
    return row ?? null
  }

  async countLive(): Promise<number> {
    const row = await this.db
      .prepare(`SELECT COUNT(*) AS n FROM share_collections WHERE user_id = ?1 AND is_enabled = 1`)
      .bind(this.userId)
      .first<{ n: number }>()
    return Number(row?.n ?? 0)
  }

  /** The enabled collection already covering a target, which is what makes publishing one a re-statement. */
  async liveForTarget(targetType: ShareCollectionKind, targetValue: string): Promise<ShareCollectionRow | null> {
    const row = await this.db
      .prepare(
        `SELECT ${COLLECTION_COLUMNS}
           FROM share_collections
          WHERE user_id = ?1 AND target_type = ?2 AND target_value = ?3 AND is_enabled = 1`,
      )
      .bind(this.userId, targetType, targetValue)
      .first<ShareCollectionRow>()
    return row ?? null
  }

  /** Creates one collection, with the target value chosen by its kind. */
  async create(input: ShareCollectionCreate): Promise<{ id: string; slug: string; row: ShareCollectionRow }> {
    if ((await this.countLive()) >= LIMITS.shareCollectionsMaxPerUser) {
      throw ApiError.badRequest(`An account can publish at most ${LIMITS.shareCollectionsMaxPerUser} collections`)
    }
    const id = newId()
    const slug = newSlug()
    const now = Date.now()
    const targetValue = input.targetType === 'manual' ? manualTargetValue(id) : input.targetValue
    try {
      await this.db
        .prepare(
          `INSERT INTO share_collections
             (id, slug, user_id, target_type, target_value, password_hash, expires_at, is_enabled, member_sort, title, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?9, ?10, ?10)`,
        )
        .bind(id, slug, this.userId, input.targetType, targetValue, input.passwordHash, input.expiresAt, input.memberSort, input.title, now)
        .run()
    } catch (error) {
      // The partial unique index is the last word on one live directory per target, and it is allowed to
      // speak: the route's own probe only covers the moment it read.
      if (isUniqueConstraintViolation(error)) {
        throw ApiError.conflict('This folder or tag already has a published collection')
      }
      throw error
    }
    const row = await this.byId(id)
    if (!row) throw ApiError.conflict('The collection could not be created. Try again')
    return { id, slug, row }
  }

  /** Re-states the policy of the collection already covering a target; its address does not move. */
  async applyPolicy(id: string, policy: ShareCollectionPolicy): Promise<boolean> {
    const written = await this.db
      .prepare(
        `UPDATE share_collections
            SET password_hash = ?1, expires_at = ?2, member_sort = ?3, title = ?4, updated_at = ?5
          WHERE id = ?6 AND user_id = ?7`,
      )
      .bind(policy.passwordHash, policy.expiresAt, policy.memberSort, policy.title, Date.now(), id, this.userId)
      .run()
    return Boolean(written.meta.changes)
  }

  /**
   * Pauses or resumes one collection.
   *
   * Resuming is not always possible: the target may have been published again while this record was
   * paused, and two live records for one target is exactly what the partial unique index forbids. The
   * probe turns that into a 409 the owner can read instead of a constraint message.
   */
  async setEnabled(row: ShareCollectionRow, enabled: boolean): Promise<boolean> {
    const next = enabled ? 1 : 0
    if (next === 1 && row.is_enabled === 0) {
      const conflict = await this.db
        .prepare(
          `SELECT id FROM share_collections
            WHERE user_id = ?1 AND is_enabled = 1 AND id <> ?2 AND target_type = ?3 AND target_value = ?4`,
        )
        .bind(this.userId, row.id, row.target_type, row.target_value)
        .first<{ id: string }>()
      if (conflict) throw ApiError.conflict('This folder or tag already has a published collection')
    }
    const written = await this.db
      .prepare(`UPDATE share_collections SET is_enabled = ?1, updated_at = ?2 WHERE id = ?3 AND user_id = ?4`)
      .bind(next, Date.now(), row.id, this.userId)
      .run()
    return Boolean(written.meta.changes)
  }

  /**
   * Revokes a collection.
   *
   * The member rows are part of the record and go with it; the shares it listed keep their own links,
   * their own passwords and their own history. Both deletes are owner-guarded, and the member delete is
   * addressed through the collection row rather than a bare id, so a foreign id empties nothing.
   */
  async delete(id: string): Promise<boolean> {
    const results = await this.db.batch([
      this.db
        .prepare(
          `DELETE FROM share_collection_members
            WHERE collection_id IN (SELECT id FROM share_collections WHERE id = ?1 AND user_id = ?2)`,
        )
        .bind(id, this.userId),
      this.db.prepare(`DELETE FROM share_collections WHERE id = ?1 AND user_id = ?2`).bind(id, this.userId),
    ])
    return Boolean(results.at(-1)?.meta.changes)
  }

  /**
   * Replaces a hand-picked collection's roster, in the order the owner gave it.
   *
   * The delete and the first chunk of inserts share one batch, so the ordinary roster is one transaction.
   * A roster at the ceiling needs more statements than one batch holds, so the rest follow in their own:
   * a half-replaced list is a directory in the wrong order for a moment, and visibility is derived anyway,
   * which beats a request that refuses to be served at all.
   */
  async replaceMembers(collectionId: string, noteIds: readonly string[]): Promise<number> {
    // The route reads the same ceiling off the body, but the store is the last word: a roster that came
    // from anywhere else still cannot outgrow the page that has to list it.
    if (noteIds.length > MAX_MANUAL_COLLECTION_MEMBERS) {
      throw ApiError.badRequest(`A hand-picked collection holds at most ${MAX_MANUAL_COLLECTION_MEMBERS} links`)
    }
    const insert = (noteId: string, index: number): D1PreparedStatement =>
      this.db
        .prepare(`INSERT INTO share_collection_members (collection_id, note_id, sort_order) VALUES (?1, ?2, ?3)`)
        .bind(collectionId, noteId, index)

    const first: D1PreparedStatement[] = [
      this.db.prepare(`DELETE FROM share_collection_members WHERE collection_id = ?1`).bind(collectionId),
      ...noteIds.slice(0, STATEMENT_CHUNK - 1).map((noteId, index) => insert(noteId, index)),
    ]
    const results = await this.db.batch(first)
    let written = results[0]?.meta.changes ?? 0
    for (let start = STATEMENT_CHUNK - 1; start < noteIds.length; start += STATEMENT_CHUNK) {
      const chunk = noteIds.slice(start, start + STATEMENT_CHUNK)
      const rest = await this.db.batch(chunk.map((noteId, offset) => insert(noteId, start + offset)))
      written += rest.reduce((total, result) => total + (result.meta.changes ?? 0), 0)
    }
    return written
  }
}

export interface PublicCollectionRow {
  id: string
  user_id: string
  target_type: string
  target_value: string
  password_hash: string | null
  expires_at: number | null
  is_enabled: number
  member_sort: string | null
  title: string | null
}

export async function findCollectionBySlug(db: D1Database, slug: string): Promise<PublicCollectionRow | null> {
  const row = await db
    .prepare(
      `SELECT id, user_id, target_type, target_value, password_hash, expires_at, is_enabled, member_sort, title
         FROM share_collections WHERE slug = ?1`,
    )
    .bind(slug)
    .first<PublicCollectionRow>()
  return row ?? null
}

export function isValidCollectionTarget(value: unknown): value is string {
  return isValidId(value)
}

export async function collectionMemberCounts(
  db: D1Database,
  rows: readonly ShareCollectionRow[],
  now: number,
): Promise<number[]> {
  const counts: number[] = []
  for (let start = 0; start < rows.length; start += STATEMENT_CHUNK) {
    const chunk = rows.slice(start, start + STATEMENT_CHUNK)
    const statements = chunk.map((row) => {
      const scope = collectionScope(row, row.target_name ?? null)
      if (scope.kind === 'manual') {
        return manualCollectionCountStatement(db, { userId: row.user_id, collectionId: row.id, now })
      }
      // A row whose kind cannot be read has no rule to count by, and `SELECT 0` keeps its slot in the
      // batch without inventing a predicate for it.
      if (scope.kind === 'unreadable') return db.prepare(`SELECT 0 AS members`)
      return collectionMemberCountStatement(db, { userId: row.user_id, target: scope.target, now })
    })
    const results = await db.batch(statements)
    for (const result of results) {
      const counted = ((result?.results ?? []) as unknown) as Array<{ members: number }>
      counts.push(Number(counted[0]?.members ?? 0))
    }
  }
  return counts
}

export function toShareCollection(row: ShareCollectionRow, members: number): ShareCollection | null {
  const kind = collectionTargetType(row)
  if (!kind) return null
  return {
    id: row.id,
    slug: row.slug,
    title: row.target_name ?? row.title ?? '',
    targetType: kind,
    targetValue: row.target_value,
    count: members,
    hasPassword: Boolean(row.password_hash),
    expiresAt: row.expires_at,
    isEnabled: row.is_enabled === 1,
    memberSort: isCollectionMemberSort(row.member_sort) ? row.member_sort : null,
    createdAt: row.created_at,
  }
}

function isUniqueConstraintViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('UNIQUE') || message.includes('constraint')
}

export async function readDirectoryPage(
  db: D1Database,
  collection: PublicCollectionRow,
  params: { now: number; cursor: CollectionCursor | null; limit: number },
): Promise<{ title: string; cursorSort: string | null; rows: CollectionMemberRow[]; count: number }> {
  const { now, cursor, limit } = params
  const record = collectionTargetRecord(collection)
  // One lookup answers both questions a derived page has: the live name in its title, and the value its
  // members carry. The record is read from the row, so a rename moves the page with the folder or tag.
  const name = record ? await collectionTargetName(db, collection.user_id, record) : null
  const scope = collectionScope(collection, name)

  if (scope.kind === 'unreadable') return { title: '', cursorSort: collection.member_sort, rows: [], count: 0 }

  const statements =
    scope.kind === 'manual'
      ? [
          manualCollectionMembersStatement(db, {
            userId: collection.user_id,
            collectionId: collection.id,
            now,
            cursor,
            limit,
          }),
          manualCollectionCountStatement(db, { userId: collection.user_id, collectionId: collection.id, now }),
        ]
      : [
          collectionMembersStatement(db, {
            userId: collection.user_id,
            target: scope.target,
            now,
            cursor,
            limit,
            sort: collection.member_sort,
          }),
          collectionMemberCountStatement(db, { userId: collection.user_id, target: scope.target, now }),
        ]
  const results = await db.batch(statements)
  return {
    title: scope.kind === 'manual' ? collection.title ?? '' : name ?? '',
    cursorSort: scope.kind === 'manual' ? 'manual' : collection.member_sort,
    rows: rowsOf(results[0]),
    count: membersOf(results[1]),
  }
}

function rowsOf(result: { results?: unknown[] } | undefined): CollectionMemberRow[] {
  return ((result?.results ?? []) as unknown) as CollectionMemberRow[]
}

function membersOf(result: { results?: unknown[] } | undefined): number {
  const counted = ((result?.results ?? []) as unknown) as Array<{ members: number }>
  return Number(counted[0]?.members ?? 0)
}
