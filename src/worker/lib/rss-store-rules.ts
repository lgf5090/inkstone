/** RSS filter rules and reading statistics queries. */


export interface RssRule {
  id: string
  feedId: string
  keyword: string
  enabled: boolean
  createdAt: number
}

export interface RuleRow {
  id: string
  feed_id: string
  keyword: string
  enabled: number
  created_at: number
}

export async function listRssRules(db: D1Database, userId: string): Promise<RssRule[]> {
  const { results } = await db.prepare('SELECT id, feed_id, keyword, enabled, created_at FROM rss_rule WHERE user_id = ?1 ORDER BY created_at DESC, id ASC')
    .bind(userId).all<RuleRow>()
  return results.map(row => ({ id: row.id, feedId: row.feed_id, keyword: row.keyword, enabled: row.enabled === 1, createdAt: row.created_at }))
}

export async function createRssRule(db: D1Database, userId: string, feedId: string, keyword: string): Promise<RssRule> {
  const rule: RssRule = { id: crypto.randomUUID(), feedId, keyword, enabled: true, createdAt: Date.now() }
  await db.prepare('INSERT INTO rss_rule (user_id, id, feed_id, keyword, enabled, created_at) VALUES (?1, ?2, ?3, ?4, 1, ?5)')
    .bind(userId, rule.id, rule.feedId, rule.keyword, rule.createdAt).run()
  return rule
}

export async function setRssRuleEnabled(db: D1Database, userId: string, id: string, enabled: boolean): Promise<RssRule | null> {
  const outcome = await db.prepare('UPDATE rss_rule SET enabled = ?1 WHERE user_id = ?2 AND id = ?3')
    .bind(enabled ? 1 : 0, userId, id).run()
  if (!outcome.meta.changes) return null
  const row = await db.prepare('SELECT id, feed_id, keyword, enabled, created_at FROM rss_rule WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id).first<RuleRow>()
  if (!row) return null
  return { id: row.id, feedId: row.feed_id, keyword: row.keyword, enabled: row.enabled === 1, createdAt: row.created_at }
}

export async function deleteRssRule(db: D1Database, userId: string, id: string): Promise<void> {
  await db.prepare('DELETE FROM rss_rule WHERE user_id = ?1 AND id = ?2').bind(userId, id).run()
}

export interface RssReadingStats {
  total: number
  read: number
  unread: number
  favorites: number
  later: number
  feeds: Array<{ feedId: string, total: number, read: number }>
  daily: Array<{ date: string, count: number }>
}

export async function loadRssReadingStats(db: D1Database, userId: string): Promise<RssReadingStats> {
  const summary = await db.prepare(
    `SELECT COUNT(*) AS total,
       SUM(CASE WHEN EXISTS (SELECT 1 FROM rss_mark m WHERE m.user_id = a.user_id AND m.kind = 'read' AND m.entry_id = a.entry_id) THEN 1 ELSE 0 END) AS read,
       SUM(CASE WHEN EXISTS (SELECT 1 FROM rss_mark m WHERE m.user_id = a.user_id AND m.kind = 'star' AND m.entry_id = a.entry_id) THEN 1 ELSE 0 END) AS favorites,
       SUM(CASE WHEN EXISTS (SELECT 1 FROM rss_mark m WHERE m.user_id = a.user_id AND m.kind = 'later' AND m.entry_id = a.entry_id) THEN 1 ELSE 0 END) AS later
       FROM rss_article a WHERE a.user_id = ?1`,
  ).bind(userId).first<{ total: number, read: number, favorites: number, later: number }>()
  const feeds = await db.prepare(
    `SELECT a.feed_id, COUNT(*) AS total,
       SUM(CASE WHEN EXISTS (SELECT 1 FROM rss_mark m WHERE m.user_id = a.user_id AND m.kind = 'read' AND m.entry_id = a.entry_id) THEN 1 ELSE 0 END) AS read
       FROM rss_article a WHERE a.user_id = ?1 GROUP BY a.feed_id ORDER BY total DESC, a.feed_id ASC LIMIT 20`,
  ).bind(userId).all<{ feed_id: string, total: number, read: number }>()
  const daily = await db.prepare(
    `SELECT strftime('%Y-%m-%d', at / 1000, 'unixepoch') AS date, COUNT(*) AS count
       FROM rss_mark WHERE user_id = ?1 AND kind = 'opened' AND at >= ?2
      GROUP BY date ORDER BY date ASC`,
  ).bind(userId, Date.now() - 6 * 86_400_000).all<{ date: string, count: number }>()
  const total = Number(summary?.total ?? 0)
  const read = Number(summary?.read ?? 0)
  return {
    total,
    read,
    unread: Math.max(0, total - read),
    favorites: Number(summary?.favorites ?? 0),
    later: Number(summary?.later ?? 0),
    feeds: feeds.results.map(row => ({ feedId: row.feed_id, total: Number(row.total), read: Number(row.read) })),
    daily: daily.results.map(row => ({ date: row.date, count: Number(row.count) })),
  }
}
