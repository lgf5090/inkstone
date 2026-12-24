import { AI_GATEWAY_PERSISTENCE_SCHEMA_STATEMENTS, AI_GATEWAY_ROUTING_SCHEMA_STATEMENTS, AI_GATEWAY_SCHEMA_STATEMENTS } from '../cloudflare/ai-gateway-schema'
import { BLOG_FAVORITE_SCHEMA_STATEMENTS, BLOG_LIKE_SCHEMA_STATEMENTS, BLOG_NEWSLETTER_INDEX_STATEMENTS, BLOG_NEWSLETTER_TABLE_STATEMENTS } from '../blog/schema'
import { DEVELOPMENT_CERTHUB_ASYNC_SCHEMA_STATEMENTS, DEVELOPMENT_CERTHUB_CORE_SCHEMA_STATEMENTS, DEVELOPMENT_CERTHUB_DNS_SCHEMA_STATEMENTS } from '../development/certhub/schema'
import { DEVELOPMENT_DATABASE_GUARD_SCHEMA_STATEMENTS } from '../development/database/schema'
import { DEVELOPMENT_GITHUB_APPS_SCHEMA_STATEMENTS, DEVELOPMENT_GITHUB_APPS_UPDATE_CHECK_MIGRATION, DEVELOPMENT_GITHUB_APPS_SKIPPED_TAG_MIGRATION, DEVELOPMENT_GITHUB_COLLECTION_PARENT_MIGRATION } from '../development/github/schema'
import { DEVELOPMENT_ICONS_AUTHOR_STATEMENTS, DEVELOPMENT_ICONS_CORE_SCHEMA_STATEMENTS, DEVELOPMENT_ICONS_JOB_EXECUTION_STATEMENTS, DEVELOPMENT_ICONS_JOB_LEASE_STATEMENTS, DEVELOPMENT_ICONS_OUTPUTS_STATEMENTS, DEVELOPMENT_ICONS_PRESETS_STATEMENTS, DEVELOPMENT_ICONS_REVISIONS_STATEMENTS, DEVELOPMENT_ICONS_SETTINGS_STATEMENTS, DEVELOPMENT_ICONS_SHARES_STATEMENTS, DEVELOPMENT_ICONS_TOKENS_STATEMENTS } from '../development/icons/schema'
import { DEVELOPMENT_XGET_AUDIT_SCHEMA_STATEMENTS } from '../development/xget/schema'
import { PROJECT_AUX_SCHEMA_STATEMENTS, PROJECT_CONTENT_SCHEMA_STATEMENTS, PROJECT_CORE_SCHEMA_STATEMENTS, PROJECT_ENHANCE_SCHEMA_STATEMENTS, PROJECT_TIME_SCHEMA_STATEMENTS } from '../project/schema'

import { TOOLS_PASSWORD_SCHEMA_STATEMENTS } from '../tools/password/schema'
import { TOOLS_SHORTLINKS_NORMALIZED_URL_SQL } from '../tools/shortlinks/schema'

import { WEBSSH_DASHBOARD_SCHEMA_STATEMENTS, WEBSSH_FORWARD_SCHEMA_STATEMENTS, WEBSSH_HOST_EGRESS_STATEMENTS, WEBSSH_HOST_FILTER_INDEX_STATEMENTS, WEBSSH_HOST_METADATA_STATEMENTS, WEBSSH_PROVIDERS_SCHEMA_STATEMENTS, WEBSSH_AI_SUMMARY_SCHEMA_STATEMENTS, WEBSSH_SESSION_REGION_STATEMENTS, WEBSSH_SCHEMA_STATEMENTS } from '../webssh/schema'
import type { SchemaMigration } from './schema-types'

export const SCHEMA_MIGRATIONS_4_B: readonly SchemaMigration[] = [
{
    // A preview link that has been opened at least once is shown as used in the admin, which is what
    // tells the owner the link reached a reader before it expired. NULL means never opened.
    version: 279,
    skipIfColumnExists: { table: 'blog_preview_tokens', column: 'used_at' },
    statements: [
      `ALTER TABLE blog_preview_tokens ADD COLUMN used_at INTEGER`,
    ],
  },
  {
    // Revoking a link stamps the row instead of deleting it, so the admin can still say the link
    // existed and was withdrawn before it ran out.
    version: 280,
    skipIfColumnExists: { table: 'blog_preview_tokens', column: 'revoked_at' },
    statements: [
      `ALTER TABLE blog_preview_tokens ADD COLUMN revoked_at INTEGER`,
    ],
  },
  {
    // A preview read arrives with the token and nothing else, so the lookup has to find the row by
    // its hash. The primary key starts with the owner, which would make that lookup a scan.
    version: 281,
    statements: [
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_blog_preview_tokens_hash
         ON blog_preview_tokens(token_hash)`,
    ],
  },
  {
    version: 282,
    statements: BLOG_NEWSLETTER_TABLE_STATEMENTS,
  },
  {
    version: 283,
    statements: BLOG_NEWSLETTER_INDEX_STATEMENTS,
  },
  {
    version: 284,
    statements: BLOG_LIKE_SCHEMA_STATEMENTS,
  },
  {
    version: 285,
    statements: BLOG_FAVORITE_SCHEMA_STATEMENTS,
  },
  {
    version: 286,
    statements: [
      `UPDATE blog_settings
       SET value = json_set(blog_settings.value, '$.items[' || entry.key || '].column', 'primary')
       FROM json_each(json_extract(blog_settings.value, '$.items')) AS entry
       WHERE blog_settings.key = 'widgets'
         AND json_extract(entry.value, '$.type') = 'stats'
         AND json_array_length(json_extract(blog_settings.value, '$.items')) = (
           SELECT COUNT(*) FROM json_each(json_extract(blog_settings.value, '$.items')) AS known
           WHERE json_extract(known.value, '$.type')
             IN ('profile', 'categories', 'series', 'tags', 'stats', 'calendar', 'announcement')
         )
         AND (
           SELECT COUNT(*) FROM json_each(json_extract(blog_settings.value, '$.items')) AS statsof
           WHERE json_extract(statsof.value, '$.type') = 'stats'
             AND json_extract(statsof.value, '$.column') = 'secondary'
         ) = 1
         AND (
           SELECT COUNT(*) FROM json_each(json_extract(blog_settings.value, '$.items')) AS calof
           WHERE json_extract(calof.value, '$.type') = 'calendar'
             AND json_extract(calof.value, '$.column') = 'secondary'
         ) = 1`,
    ],
  },
  {
    // The self-hosted AI gateway keeps its own quota ledger, key table and request evidence. Cloudflare's
    // GraphQL total reconciles it, but the gate must be local or concurrent requests would overshoot.
    // 287 starts here: 277–286 are already claimed on `test` (286 by the blog layout fix).
    version: 287,
    statements: AI_GATEWAY_SCHEMA_STATEMENTS,
  },
  {
    // Responses persistence (`previous_response_id`) and the retention ledger for generated images.
    // 288 follows 287; nothing above is touched.
    version: 288,
    statements: AI_GATEWAY_PERSISTENCE_SCHEMA_STATEMENTS,
  },
  {
    // Shortlinks analytics rollup: one row per link per UTC day. Kept beside the raw click ledger,
    // which stays the precise source for drills and custom ranges.
    version: 289,
    statements: [
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_clicks_daily (
         user_id TEXT NOT NULL,
         link_id INTEGER NOT NULL,
         day TEXT NOT NULL,
         clicks INTEGER NOT NULL DEFAULT 0,
         last_updated INTEGER NOT NULL,
         PRIMARY KEY (user_id, link_id, day)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_clicks_daily_user
         ON tools_shortlinks_clicks_daily(user_id, day)`,
    ],
  },
  {
    version: 290,
    statements: [
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_breakdown_daily (
         user_id TEXT NOT NULL,
         link_id INTEGER NOT NULL,
         day TEXT NOT NULL,
         dimension TEXT NOT NULL,
         name TEXT NOT NULL,
         count INTEGER NOT NULL DEFAULT 0,
         last_updated INTEGER NOT NULL,
         PRIMARY KEY (user_id, link_id, day, dimension, name)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_breakdown_daily_user
         ON tools_shortlinks_breakdown_daily(user_id, dimension, day)`,
    ],
  },
  {
    version: 291,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'last_clicked_at' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN last_clicked_at INTEGER`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_links_last_click
         ON tools_shortlinks_links(user_id, last_clicked_at DESC)`,
    ],
  },
  {
    version: 292,
    skipIfColumnExists: { table: 'tools_shortlinks_settings', column: 'stats_rollup_enabled' },
    statements: [
      `ALTER TABLE tools_shortlinks_settings ADD COLUMN stats_rollup_enabled INTEGER NOT NULL DEFAULT 1`,
    ],
  },
  {
    version: 293,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'lifecycle_state' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'active'`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_links_lifecycle
         ON tools_shortlinks_links(user_id, lifecycle_state)`,
    ],
  },
  {
    version: 294,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'normalized_url' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN normalized_url TEXT`,
      `UPDATE tools_shortlinks_links SET normalized_url = lower(trim(url)) WHERE normalized_url IS NULL`,
      `UPDATE tools_shortlinks_links SET normalized_url = NULL
        WHERE id NOT IN (SELECT MIN(id) FROM tools_shortlinks_links GROUP BY user_id, normalized_url)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_tools_shortlinks_links_normalized_url
         ON tools_shortlinks_links(user_id, normalized_url) WHERE normalized_url IS NOT NULL`,
      `UPDATE tools_shortlinks_bundles SET name = name || ' #' || id
        WHERE id NOT IN (SELECT MIN(id) FROM tools_shortlinks_bundles GROUP BY user_id, name)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_tools_shortlinks_bundles_name
         ON tools_shortlinks_bundles(user_id, name)`,
    ],
  },
  {
    version: 295,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'edge_flags' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN edge_flags INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 296,
    statements: [
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_tags (
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, name)
      )`,
      `CREATE TABLE IF NOT EXISTS tools_shortlinks_link_tags (
        user_id TEXT NOT NULL,
        link_id INTEGER NOT NULL,
        tag_name TEXT NOT NULL,
        PRIMARY KEY (user_id, link_id, tag_name)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_tools_shortlinks_link_tags_tag
         ON tools_shortlinks_link_tags(user_id, tag_name)`,
    ],
  },
  {
    version: 297,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'routing_rules' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN routing_rules TEXT`,
    ],
  },
  {
    version: 298,
    statements: WEBSSH_SCHEMA_STATEMENTS,
  },
  {
    // Per-account switches for routing relay traffic through an AI Gateway. 299 is the first number
    // free above the short-link batch (289–297), and WebSSH spent 298 on its own branch.
    // A fresh database also gets the table from `SCHEMA_STATEMENTS`, where `IF NOT EXISTS` applies.
    version: 299,
    statements: AI_GATEWAY_ROUTING_SCHEMA_STATEMENTS,
  },
  {
    version: 301,
    statements: WEBSSH_DASHBOARD_SCHEMA_STATEMENTS,
  },
  {
    version: 304,
    statements: WEBSSH_FORWARD_SCHEMA_STATEMENTS,
  },
  {
    // The WebSSH AI handoff note. 313 is the first free number above the other WebSSH lanes
    // (301 monitoring, 304 files/forwarding); every statement is `IF NOT EXISTS`, so a fresh
    // database and one already past this number agree.
    version: 313,
    statements: WEBSSH_AI_SUMMARY_SCHEMA_STATEMENTS,
  },
  {
    // Open Graph preview payloads for social crawlers. 314 is the first free short-link number:
    // 300–313 belong to other branches (301 monitoring, 304 files/forwarding, 307+ terminal,
    // 310–312 host list UI, 313 WebSSH-AI).
    version: 314,
    skipIfColumnExists: { table: 'tools_shortlinks_links', column: 'og_preview' },
    statements: [
      `ALTER TABLE tools_shortlinks_links ADD COLUMN og_preview TEXT`,
    ],
  },
  {
    version: 315,
    statements: WEBSSH_HOST_METADATA_STATEMENTS,
  },
  {
    version: 316,
    statements: WEBSSH_PROVIDERS_SCHEMA_STATEMENTS,
  },
  {
    version: 317,
    statements: WEBSSH_HOST_FILTER_INDEX_STATEMENTS,
  },
  {
    version: 318,
    skipIfColumnExists: { table: 'webssh_hosts', column: 'egress' },
    statements: WEBSSH_HOST_EGRESS_STATEMENTS,
  },
  {
    version: 319,
    skipIfColumnExists: { table: 'webssh_sessions', column: 'region' },
    statements: WEBSSH_SESSION_REGION_STATEMENTS,
  },
  {
    version: 322,
    statements: DEVELOPMENT_CERTHUB_CORE_SCHEMA_STATEMENTS,
  },
  {
    version: 323,
    statements: DEVELOPMENT_CERTHUB_ASYNC_SCHEMA_STATEMENTS,
  },
  {
    version: 324,
    statements: DEVELOPMENT_CERTHUB_DNS_SCHEMA_STATEMENTS,
  },
  {
    version: 320,
    statements: DEVELOPMENT_ICONS_CORE_SCHEMA_STATEMENTS,
  },
  {
    version: 321,
    statements: DEVELOPMENT_ICONS_SETTINGS_STATEMENTS,
  },
  {
    // The password vault's old `recovery_hint` column held the first three characters of the master
    // password under a key shipped in the bundle; nothing has read it since 170, but the bytes stayed
    // in D1. 325 is the first number free above the reserved WebSSH/icon lanes (318–321) and the
    // certhub lane (322–324). A fresh database never has the column, so `skipIfColumnMissing` makes
    // the version a no-op there and the ledger still records that the question was asked.
    version: 325,
    skipIfColumnMissing: { table: 'tools_password_vault', column: 'recovery_hint' },
    statements: [
      `ALTER TABLE tools_password_vault DROP COLUMN recovery_hint`,
    ],
  },
  {
    // The password module's security log: unlock, re-auth, reset, wipe, restore, backup and refused
    // confirmations, queryable from the UI. Idempotent through `IF NOT EXISTS`, and 326 sits beside
    // 325 above the same reserved lanes.
    version: 326,
    statements: TOOLS_PASSWORD_SCHEMA_STATEMENTS,
  },
  {
    version: 327,
    statements: DEVELOPMENT_ICONS_OUTPUTS_STATEMENTS,
  },
  {
    version: 328,
    statements: DEVELOPMENT_ICONS_JOB_EXECUTION_STATEMENTS,
    skipIfColumnExists: { table: 'development_icons_jobs', column: 'execution' },
  },
  {
    // The reader's own choice of verifier cost (low/standard/high) plus the verify times this
    // deployment measured for the tiers it has actually run. 329 is the first number free above the
    // reserved 318–321 (WebSSH/icons), 322–324 (certhub) and 327–328 (other lanes); `skipIfColumnExists`
    // makes this a no-op on a database whose settings table already carries the column, and on a
    // fresh database the statements above already created it.
    version: 329,
    skipIfColumnExists: { table: 'tools_password_settings', column: 'verifier_cost' },
    statements: [
      `ALTER TABLE tools_password_settings ADD COLUMN verifier_cost INTEGER NOT NULL DEFAULT 10`,
      `ALTER TABLE tools_password_settings ADD COLUMN verifier_samples TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE tools_password_settings ADD COLUMN verifier_measured_at INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 340,
    statements: DEVELOPMENT_DATABASE_GUARD_SCHEMA_STATEMENTS,
  },
  {
    version: 350,
    statements: DEVELOPMENT_XGET_AUDIT_SCHEMA_STATEMENTS,
  },
  {
    // The missing-provider audit line is read by "was this reported in the last hour?" on every
    // queue wake; without (order, kind, created_at) the read walks the order's whole event history.
    // 360 starts a fresh lane above the reservations for the api-client (330), database-studio (340)
    // and xget (350) branches.
    version: 360,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_certhub_events_user_order_kind
         ON development_certhub_events(user_id, order_id, kind, created_at DESC)`,
    ],
  },
  {
    // Auto-binding a stored order walks the account's providers once per waiting order; the zone
    // name is the column that decides the match, so it gets the index rather than a full table scan.
    // 340/350/360 belong to the database-studio, xget and earlier certhub lanes, so this starts at 380.
    version: 380,
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_certhub_dns_user_zone
         ON development_certhub_dns_providers(user_id, zone_name)`,
    ],
  },
  {
    version: 381,
    statements: DEVELOPMENT_GITHUB_APPS_SCHEMA_STATEMENTS,
  },
  {
    version: 382,
    statements: DEVELOPMENT_GITHUB_APPS_UPDATE_CHECK_MIGRATION,
  },
  {
    version: 383,
    statements: DEVELOPMENT_GITHUB_APPS_SKIPPED_TAG_MIGRATION,
  },
  {
    version: 384,
    statements: DEVELOPMENT_GITHUB_COLLECTION_PARENT_MIGRATION,
  },
  {
    // The project tables were numbered 287+ on their own branch; `test` had already spent
    // 287–384, so they follow it here rather than reusing a version the ledger already holds.
    version: 385,
    statements: PROJECT_CORE_SCHEMA_STATEMENTS,
  },
  {
    version: 386,
    statements: PROJECT_CONTENT_SCHEMA_STATEMENTS,
  },
  {
    version: 387,
    statements: PROJECT_AUX_SCHEMA_STATEMENTS,
  },
  {
    version: 388,
    statements: PROJECT_ENHANCE_SCHEMA_STATEMENTS,
  },
  {
    // The view type list lives in PROJECT_VIEW_TYPES and is enforced by ProjectViewTypeSchema at the
    // API boundary. The table used to repeat it as a CHECK, which a new view type could not get past:
    // CREATE TABLE IF NOT EXISTS leaves an existing constraint alone, so adding 'dashboard' to the
    // enum made the write fail with a 500 on every database created before it. Rebuild without the
    // duplicate list, carrying every row across unchanged.
    version: 390,
    statements: [
      `CREATE TABLE IF NOT EXISTS project_views_rebuild (
         id TEXT PRIMARY KEY,
         board_id TEXT NOT NULL,
         title TEXT NOT NULL DEFAULT '',
         view_type TEXT NOT NULL,
         fields TEXT NOT NULL DEFAULT '{}',
         position REAL NOT NULL DEFAULT 0,
         created_by TEXT NOT NULL,
         modified_by TEXT NOT NULL,
         create_at INTEGER NOT NULL,
         update_at INTEGER NOT NULL,
         delete_at INTEGER NOT NULL DEFAULT 0
       )`,
      `INSERT INTO project_views_rebuild
         (id, board_id, title, view_type, fields, position, created_by, modified_by, create_at, update_at, delete_at)
         SELECT id, board_id, title, view_type, fields, position, created_by, modified_by, create_at, update_at, delete_at
         FROM project_views`,
      'DROP TABLE project_views',
      'ALTER TABLE project_views_rebuild RENAME TO project_views',
      `CREATE INDEX IF NOT EXISTS idx_project_views_board
         ON project_views(board_id, delete_at, position)`,
    ],
  },
  {
    // Archiving a board hides it from the live list without deleting it; the column defaults to 0 so
    // every existing board stays live. Guarded so a fresh database (whose CREATE TABLE already carries
    // the column) records the version without re-adding it.
    version: 391,
    skipIfColumnExists: { table: 'project_boards', column: 'archived' },
    statements: ['ALTER TABLE project_boards ADD COLUMN archived INTEGER NOT NULL DEFAULT 0'],
  },
  {
    // A repeating card stores its rule as JSON; null is an ordinary card. Guarded so a fresh database
    // (whose CREATE TABLE already carries the column) records the version without re-adding it.
    version: 392,
    skipIfColumnExists: { table: 'project_cards', column: 'recurrence' },
    statements: ['ALTER TABLE project_cards ADD COLUMN recurrence TEXT'],
  },
  {
    // Public links expose comments only after the owner opts in; the default keeps existing shares
    // private. Guarded so a fresh database, whose CREATE TABLE already carries the column, records
    // the version without re-adding it.
    version: 393,
    skipIfColumnExists: { table: 'project_shares', column: 'show_comments' },
    statements: ['ALTER TABLE project_shares ADD COLUMN show_comments INTEGER NOT NULL DEFAULT 0'],
  },
  {
    // Time tracking writes its own intervals rather than a running total, so a correction is a row
    // edit and two people timing the same card cannot overwrite each other.
    version: 394,
    statements: PROJECT_TIME_SCHEMA_STATEMENTS,
  },
  {
    // Renewals retry with backoff; the attempt counter lives on the source certificate so a failed
    // renewal child no longer causes a new order on every cron tick.
    version: 623,
    skipIfColumnExists: { table: 'development_certhub_orders', column: 'renew_attempts' },
    statements: ['ALTER TABLE development_certhub_orders ADD COLUMN renew_attempts INTEGER NOT NULL DEFAULT 0'],
  },
  {
    // An idempotency key may only replay the same request; storing its digest lets a conflicting
    // payload be rejected instead of silently returning the old order.
    version: 624,
    skipIfColumnExists: { table: 'development_certhub_orders', column: 'request_hash' },
    statements: ["ALTER TABLE development_certhub_orders ADD COLUMN request_hash TEXT NOT NULL DEFAULT ''"],
  },
  {
    // Revocation now claims the order with a revoking status before calling the CA, so a concurrent
    // action can no longer leave a revoked certificate visible as issued. SQLite cannot widen a CHECK
    // constraint in place, so the table is rebuilt with the same columns plus the new status.
    version: 625,
    statements: [
      `CREATE TABLE development_certhub_orders_revoking (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        ca TEXT NOT NULL,
        environment TEXT NOT NULL,
        key_algorithm TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        subject_json TEXT NOT NULL DEFAULT '{}',
        auto_renew INTEGER NOT NULL DEFAULT 1,
        renew_at INTEGER,
        renew_attempts INTEGER NOT NULL DEFAULT 0,
        order_expires_at INTEGER,
        acme_order_url TEXT NOT NULL DEFAULT '',
        finalize_url TEXT NOT NULL DEFAULT '',
        csr_object_key TEXT NOT NULL DEFAULT '',
        cert_object_key TEXT NOT NULL DEFAULT '',
        chain_object_key TEXT NOT NULL DEFAULT '',
        key_object_key TEXT NOT NULL DEFAULT '',
        key_fingerprint TEXT NOT NULL DEFAULT '',
        serial_number TEXT NOT NULL DEFAULT '',
        issuer TEXT NOT NULL DEFAULT '',
        cert_not_before INTEGER,
        cert_not_after INTEGER,
        issued_at INTEGER,
        revoked_at INTEGER,
        revoke_reason INTEGER,
        key_purged_at INTEGER,
        failure_code TEXT,
        failure_message TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_attempt_at INTEGER,
        lock_owner TEXT,
        locked_until INTEGER,
        renew_from_order_id TEXT,
        idempotency_key TEXT NOT NULL DEFAULT '',
        request_hash TEXT NOT NULL DEFAULT '',
        deleted_at INTEGER,
        version INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id),
        CHECK (key_algorithm IN ('rsa2048','eccp256','eccp384')),
        CHECK (status IN ('queued','creating_order','awaiting_dns','awaiting_http',
                          'validating','ready','finalizing','issued','failed',
                          'revoking','revoked','expired','canceled','deleting')),
        CHECK (auto_renew IN (0,1))
      )`,
      `INSERT INTO development_certhub_orders_revoking (
        user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
        renew_at, renew_attempts, order_expires_at, acme_order_url, finalize_url, csr_object_key,
        cert_object_key, chain_object_key, key_object_key, key_fingerprint, serial_number, issuer,
        cert_not_before, cert_not_after, issued_at, revoked_at, revoke_reason, key_purged_at,
        failure_code, failure_message, attempts, last_attempt_at, lock_owner, locked_until,
        renew_from_order_id, idempotency_key, request_hash, deleted_at, version, created_at, updated_at
      ) SELECT
        user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
        renew_at, renew_attempts, order_expires_at, acme_order_url, finalize_url, csr_object_key,
        cert_object_key, chain_object_key, key_object_key, key_fingerprint, serial_number, issuer,
        cert_not_before, cert_not_after, issued_at, revoked_at, revoke_reason, key_purged_at,
        failure_code, failure_message, attempts, last_attempt_at, lock_owner, locked_until,
        renew_from_order_id, idempotency_key, request_hash, deleted_at, version, created_at, updated_at
      FROM development_certhub_orders`,
      'DROP TABLE development_certhub_orders',
      'ALTER TABLE development_certhub_orders_revoking RENAME TO development_certhub_orders',
      `CREATE INDEX IF NOT EXISTS idx_certhub_orders_user_status_updated
         ON development_certhub_orders(user_id, status, updated_at DESC, id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_certhub_orders_user_renew
         ON development_certhub_orders(user_id, renew_at)`,
      `CREATE INDEX IF NOT EXISTS idx_certhub_orders_user_not_after
         ON development_certhub_orders(user_id, cert_not_after)`,
      `CREATE INDEX IF NOT EXISTS idx_certhub_orders_user_created
         ON development_certhub_orders(user_id, created_at DESC, id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_certhub_orders_renew_from
         ON development_certhub_orders(user_id, renew_from_order_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_certhub_orders_idempotency
         ON development_certhub_orders(user_id, idempotency_key)
         WHERE idempotency_key <> ''`,
    ],
  },
  {
    version: 626,
    skipIfColumnExists: { table: 'development_certhub_orders', column: 'tags_json' },
    statements: [
      "ALTER TABLE development_certhub_orders ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'",
      "ALTER TABLE development_certhub_orders ADD COLUMN note TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE development_certhub_orders ADD COLUMN source TEXT NOT NULL DEFAULT 'web'",
      `CREATE INDEX IF NOT EXISTS idx_certhub_orders_user_source
         ON development_certhub_orders(user_id, source, updated_at DESC, id DESC)`,
    ],
  },
  {
    version: 627,
    statements: [
      `CREATE TABLE IF NOT EXISTS development_certhub_api_logs (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        token_id TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        status INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        error_code TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_certhub_api_logs_user_created
         ON development_certhub_api_logs(user_id, created_at DESC, id DESC)`,
    ],
  },
  {
    version: 628,
    skipIfColumnExists: { table: 'development_certhub_settings', column: 'deploy_webhook_url' },
    statements: [
      "ALTER TABLE development_certhub_settings ADD COLUMN deploy_webhook_url TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE development_certhub_settings ADD COLUMN deploy_webhook_ciphertext TEXT NOT NULL DEFAULT ''",
    ],
  },
  {
    // Dedupe keys previously lowercased the whole URL, merging paths and queries that servers may
    // treat as distinct. Recompute existing keys with only the scheme and authority lowercased.
    version: 596,
    statements: [
      `UPDATE tools_shortlinks_links SET normalized_url = ${TOOLS_SHORTLINKS_NORMALIZED_URL_SQL} WHERE normalized_url IS NOT NULL`,
    ],
  },
  {
    // The daily rollup tables were never read by any query; drop the unused materialized copies and
    // keep the raw click ledger as the single source of truth.
    version: 597,
    statements: [
      'DROP TABLE IF EXISTS tools_shortlinks_clicks_daily',
      'DROP TABLE IF EXISTS tools_shortlinks_breakdown_daily',
    ],
  },
  {
    // Tag names live on tools_shortlinks_link_tags; the separate catalog table was written but
    // never read or cleaned up, so drop it.
    version: 598,
    statements: ['DROP TABLE IF EXISTS tools_shortlinks_tags'],
  },
  {
    // Backups list shows the link count without fetching and parsing every file from R2.
    version: 599,
    skipIfColumnExists: { table: 'tools_shortlinks_backups', column: 'link_count' },
    statements: ['ALTER TABLE tools_shortlinks_backups ADD COLUMN link_count INTEGER NOT NULL DEFAULT 0'],
  },
  {
    // Link lifecycle used to stamp slug.disabled_at whenever the link was disabled. Now the two
    // switches are independent; clear the stale stamps on links that are not active while keeping
    // deliberate per-alias disables on active links.
    version: 600,
    statements: [
      `UPDATE tools_shortlinks_slugs SET disabled_at = NULL
       WHERE link_id IN (SELECT id FROM tools_shortlinks_links WHERE lifecycle_state != 'active')`,
    ],
  },
  {
    version: 610,
    skipIfColumnExists: { table: 'development_icons_jobs', column: 'lease_expires_at' },
    statements: DEVELOPMENT_ICONS_JOB_LEASE_STATEMENTS,
  },
  {
    version: 611,
    skipIfColumnExists: { table: 'development_icons_assets', column: 'deleted_at' },
    statements: DEVELOPMENT_ICONS_REVISIONS_STATEMENTS,
  },
  {
    version: 612,
    statements: DEVELOPMENT_ICONS_SHARES_STATEMENTS,
  },
  {
    version: 613,
    statements: DEVELOPMENT_ICONS_TOKENS_STATEMENTS,
  },
  {
    version: 614,
    skipIfColumnExists: { table: 'development_icons_assets', column: 'author' },
    statements: DEVELOPMENT_ICONS_AUTHOR_STATEMENTS,
  },
  {
    version: 615,
    statements: DEVELOPMENT_ICONS_PRESETS_STATEMENTS,
  },
]
