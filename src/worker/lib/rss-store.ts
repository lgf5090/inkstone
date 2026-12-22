/**
 * The reading library as rows.
 *
 * The account used to keep this as one JSON column, so starring an article sent the whole library
 * and a second device's newer save quietly replaced subscriptions it had never touched. Rows let one
 * change stay one change: a write is diffed against what is stored and only the rows that moved are
 * touched. Article rows live separately from the library: the scheduler stores bounded article text
 * for cross-device reading, while this module keeps subscriptions and the decisions made about them.
 *
 * The legacy column doubles as the migration marker, which is what separates an empty library from
 * an unmigrated one: rows are only authoritative once the account has an `rss_state` row, and the
 * column is set to NULL the moment it has been split. A reader who deleted every subscription keeps
 * the state row and an empty table set, and never re-runs the split.
 */

export type { RssStored } from './rss-store-types'
export { readRssEnvelope } from './rss-store-rows'
export type { RssEnvelope } from './rss-store-rows'
export type { RssStatement } from './rss-store-write'
export { storeRssLibrary, rssMarkPatchFits, storeRssPatch, loadRssLibrary, accountExists, rssFeedExists } from './rss-store-library'
export type { RssWriteReport, RssRowPatch } from './rss-store-library'
export { articleScope, saveServerRssArticles, loadServerRssArticles, loadServerRssArticleBackup, restoreServerRssArticles, queryServerRssArticles, searchServerRssArticles, loadServerRssArticle, loadServerRssArticleCounts } from './rss-store-articles'
export type { RssArticleField, RssArticleMarkFilter, RssArticleQuery, RssArticlePage, RssArticleBackupPage } from './rss-store-articles'
export { listRssRules, createRssRule, setRssRuleEnabled, deleteRssRule, loadRssReadingStats } from './rss-store-rules'
export type { RssRule, RssReadingStats } from './rss-store-rules'
