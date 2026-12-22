/**
 * The reads and writes a published to-do feed needs, kept in the module that owns the `todos_*`
 * tables.
 *
 * A route must not write SQL — `tests/worker-layering.test.ts` counts every `.prepare(` under
 * `src/worker/routes/` and fails on a non-zero total, and the reason is not style: nine routes once
 * carried their own queries, and the fix showed the other direction too, with a store importing a
 * route's helper. So the feed's reads and writes live here, next to the schema that declares their
 * columns.
 *
 * The public reads are narrower than anything the account's own app asks for. A feed is the owner's
 * text reaching a third-party calendar, so `loadFeedTasks` names the columns a calendar may see and
 * never reads `note_id`, `conversation_id`, or a passcode hash; `findFeed` returns only what a public
 * request may be judged by — who owns the feed, whether it still lives, and what guards it. The
 * owner's listing goes one step further and never selects the hash at all, only whether there is one.
 */
import { LIMITS } from '@shared/constants'
import { MAX_TASKS_PER_QUERY, parseRepeatRule } from '@shared/todos/model'
import { SQL_TASK_OPEN } from '@shared/todos/status'
import { TASK_VISIBLE_PREDICATE } from '../assistant/store'
import type { IcsTask } from './ics'

export type FeedRow = {
  user_id: string
  password_hash: string | null
  expires_at: number | null
  revoked_at: number | null
}

/** One feed as the owner's list may see it: the address and its guards, never the passcode hash. */
export type OwnFeedRow = {
  slug: string
  /** `1` when a passcode is stored, `0` otherwise — the column's presence is all a screen needs. */
  has_password: number
  expires_at: number | null
  created_at: number
}

export type NewFeed = {
  slug: string
  userId: string
  /** Already hashed by the caller; this module never sees a plaintext passcode. */
  passwordHash: string | null
  expiresAt: number | null
  now: number
}

type TaskRow = {
  id: string
  title: string
  description: string
  priority: string
  due_at: number
  due_all_day: number | null
  due_on: string | null
  time_estimate_ms: number | null
  repeat_rule: string | null
}

/** The feed a published slug names, whether or not it is still alive — the caller decides what a dead one says. */
export async function findFeed(db: D1Database, slug: string): Promise<FeedRow | null> {
  return (
    (await db
      .prepare(
        `SELECT user_id, password_hash, expires_at, revoked_at FROM todos_feeds WHERE slug = ?1`,
      )
      .bind(slug)
      .first<FeedRow>()) ?? null
  )
}

/**
 * How many live (non-revoked) feeds one account holds, the number the creation ceiling counts.
 *
 * Expired rows still count: they are visible in the owner's list and can be revoked there, which is
 * what frees a slot before the hourly sweep removes them.
 */
export async function countActiveFeeds(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM todos_feeds WHERE user_id = ?1 AND revoked_at IS NULL`)
    .bind(userId)
    .first<{ n: number | null }>()
  return row?.n ?? 0
}

/**
 * Publish one feed under a freshly minted slug, unless the account already holds its ceiling.
 *
 * A plain insert rather than an upsert over `(user_id, slug)`: every mint is a new address, and the
 * random slug is the primary key's other half, so there is no earlier row this write could mean to
 * replace. A collision is left to the unique index and fails loudly instead of silently rotating the
 * address the caller is about to copy. The ceiling rides the same statement as a conditional insert,
 * so two concurrent creates cannot both squeeze past a separate count; `false` means the account is
 * at its limit.
 */
export async function insertFeed(
  db: D1Database,
  feed: NewFeed,
  maxPerUser = LIMITS.todoFeedsPerAccount,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO todos_feeds (slug, user_id, password_hash, expires_at, revoked_at, created_at)
       SELECT ?1, ?2, ?3, ?4, NULL, ?5
        WHERE (SELECT COUNT(*) FROM todos_feeds WHERE user_id = ?2 AND revoked_at IS NULL) < ?6`,
    )
    .bind(feed.slug, feed.userId, feed.passwordHash, feed.expiresAt, feed.now, maxPerUser)
    .run()
  return (result.meta?.changes ?? 0) > 0
}

/** The feeds an account can still manage, newest first; revoked rows stay in the table but leave this list. */
export async function listFeeds(db: D1Database, userId: string): Promise<OwnFeedRow[]> {
  const { results } = await db
    .prepare(
      `SELECT slug, (password_hash IS NOT NULL) AS has_password, expires_at, created_at
         FROM todos_feeds
        WHERE user_id = ?1 AND revoked_at IS NULL
        ORDER BY created_at DESC, slug DESC`,
    )
    .bind(userId)
    .all<OwnFeedRow>()
  return results ?? []
}

/**
 * Soft-revoke one of the account's feeds.
 *
 * An update rather than a delete, so the address is never minted again and a stale calendar keeps
 * getting the same 404 it would for an address that never existed. The account is part of the
 * predicate, so another account's slug changes nothing and the caller sees a 404 like any other id.
 * `false` means no live row matched — already revoked, never existed, or not this account's.
 */
export async function revokeFeed(
  db: D1Database,
  userId: string,
  slug: string,
  now: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE todos_feeds SET revoked_at = ?3
        WHERE user_id = ?1 AND slug = ?2 AND revoked_at IS NULL`,
    )
    .bind(userId, slug, now)
    .run()
  return (result.meta?.changes ?? 0) > 0
}

/** How long an expired feed row is kept before the hourly sweep removes it. */
export const FEED_EXPIRED_RETENTION_DAYS = 30

/** The most expired feed rows one sweep removes, so a backlog drains across several fires. */
export const FEED_PURGE_LIMIT = 200

/**
 * Deletes feeds that expired past the retention window.
 *
 * A revoked feed is kept on purpose (its slug keeps answering 404), but an expired one no longer
 * serves a calendar and keeping it forever only grows the table the public route reads. The sweep is
 * bounded and cross-account because the hourly cron is; `slug` is unique so the subselect names rows
 * one-to-one. Re-running is harmless: an empty page deletes nothing.
 */
export async function purgeExpiredTodoFeeds(
  db: D1Database,
  now = Date.now(),
  limit = FEED_PURGE_LIMIT,
): Promise<number> {
  const cutoff = now - FEED_EXPIRED_RETENTION_DAYS * 24 * 60 * 60 * 1000
  const capped = Math.min(FEED_PURGE_LIMIT, Math.max(1, Math.trunc(limit)))
  const result = await db
    .prepare(
      `DELETE FROM todos_feeds
        WHERE slug IN (
          SELECT slug FROM todos_feeds
           WHERE expires_at IS NOT NULL AND revoked_at IS NULL AND expires_at < ?1
           ORDER BY expires_at ASC LIMIT ?2
        )`,
    )
    .bind(cutoff, capped)
    .run()
  return result.meta?.changes ?? 0
}

/**
 * What the calendar may show: open tasks with a due date up to the horizon, oldest first.
 *
 * The same visibility rule the app's own listings open with, so a list put away on the reader's side
 * is gone from the address a third-party calendar polls on its next fetch as well — a shelf the reader
 * cannot see past is not a shelf their calendar should see past.
 *
 * The `LIMIT` is {@link MAX_TASKS_PER_QUERY}, the ceiling the task listing caps at: this address is
 * public and polled on a timer, and an uncapped read of one account's table on every poll is a
 * denial-of-service handle. It is deliberately not raised. What an account holds past it is not silently
 * missing — the read comes back *full* when it was cut, which is a countable fact, and the document
 * rendered from these rows states it at calendar level (`todos/ics`'s truncation notice). Anything that
 * changes this ceiling has to change the number the notice prints with it, which is why both read the one
 * shared constant rather than spelling 500 twice.
 */
export async function loadFeedTasks(db: D1Database, userId: string, horizonEnd: number): Promise<IcsTask[]> {
  const { results } = await db
    .prepare(
      `SELECT id, title, description, priority, due_at, due_all_day, due_on, time_estimate_ms, repeat_rule
         FROM todos_tasks
        WHERE user_id = ?1 AND ${SQL_TASK_OPEN} AND ${TASK_VISIBLE_PREDICATE}
          AND due_at IS NOT NULL AND due_at <= ?2
        ORDER BY due_at ASC, id ASC
        LIMIT ?3`,
    )
    .bind(userId, horizonEnd, MAX_TASKS_PER_QUERY)
    .all<TaskRow>()
  return (results ?? []).map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    priority: toPriority(row.priority),
    dueAt: Number(row.due_at),
    dueAllDay: row.due_all_day === 1,
    dueOn: row.due_on,
    timeEstimateMs: row.time_estimate_ms === null ? null : Number(row.time_estimate_ms),
    repeat: parseRepeatRule(parseStoredRepeat(row.repeat_rule)),
  }))
}

function toPriority(value: string): IcsTask['priority'] {
  return value === 'low' || value === 'high' || value === 'urgent' ? value : 'medium'
}

/** A stored `repeat_rule` is JSON text; a malformed one simply means "does not repeat", never a 500. */
function parseStoredRepeat(raw: string | null): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}
