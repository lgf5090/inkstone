# YouTube module

The YouTube app is split between a Cloudflare Worker API under `src/worker/youtube/`, the browser UI
under `src/client/features/youtube/`, and shared models/tree/format rules under `src/shared/youtube/`.
This note is the operational reference for bindings, storage, quotas, limits, endpoints, media keys,
and backups.

## Bindings and environment

| Name | Required | Purpose and validation |
| --- | --- | --- |
| `DB` | yes | D1 database holding the six `youtube_*` tables. |
| `CREDENTIAL_VAULT` | for saving a key | Durable Object that seals a stored API key under `youtube:settings`. Without it the Worker secret can still be used, but saving/removing a stored key is unavailable. |
| `FILES` | optional | R2 bucket for the media cache. Without R2 images are still served, with a short cache header and no persistent write. |
| `YOUTUBE_API_KEY` | optional secret | Worker secret fallback when no stored key is configured or the stored key cannot be decrypted. Without any key, library routes still work and upstream routes return `503`. |
| `YOUTUBE_API_BASE` | optional | Default `https://www.googleapis.com/youtube/v3`. Must be `https`, or loopback `http` for a local adapter; no credentials, query, or fragment; trailing slashes are trimmed. |
| `YOUTUBE_IMAGE_BASE` | optional | Default `https://i.ytimg.com/vi`. Same URL rules as `YOUTUBE_API_BASE`. |
| `YOUTUBE_REGION_CODE` | optional | Two uppercase letters, e.g. `US`; unset leaves Google's default region. |
| `YOUTUBE_DAILY_QUOTA` | optional | Integer `1` to `1,000,000`; default `10,000`. This is the deployment's local daily budget, which can be lower than Google's quota. |

Invalid deployment values fail fast with a clear configuration error on first use. Stored settings in
`youtube_settings` (`id = 'instance'`) override the region and daily quota; region/quota writes are
owner-only. The stored API key ciphertext is never returned, and decryption failures return only a
generic message while the internal reason goes to `console.warn`.

## Quota ledger and search limits

All upstream YouTube Data API calls spend **shared daily units** recorded in `youtube_quota_usage`
keyed by `(date, endpoint)`. Costs live in `YOUTUBE_QUOTA_COSTS`:

| Upstream call | Units | Notes |
| --- | --- | --- |
| `search` | 100 | Also counted as one search call for the search cap. |
| `videos`, `channels`, `playlists`, `playlistItems`, `commentThreads`, `comments` | 1 each | Shared daily unit budget. |

Composite routes reserve the full cost before work begins and consume actual usage afterwards, for
example search page `search + videos = 101`, channel search fallback `search + channels = 101`,
channel videos `channels + playlistItems + videos = 3`, and playlist videos
`playlistItems + videos = 2`. Failed or empty-item reservations are released. Search is capped at both
`YOUTUBE_SEARCH_DAILY_LIMIT = 100` and what the unit budget can afford:
`min(100, floor(limit / 100))`. The quota API and settings dialog show the same shared ledger.

## Per-account rate limits and library caps

| Surface | Limit | Lock | Key |
| --- | --- | --- | --- |
| Upstream API routes | 120 requests / 60 s | 30 s | `youtube-api:<userId>` |
| Search (including channel fallback) | 10 requests / 10 min | 2 min | `youtube-search:<userId>` |
| Media endpoints | 120 requests / 60 s | 10 s | user + IP |
| Settings connection test | 6 requests / 60 s | 30 s | `youtube-settings-test:<userId>` |

Library caps: 2,000 saved videos, 500 channels, 500 playlists, 500 tags; up to 50 tags per video;
tag name 32 chars; notes 2,000 chars; stored data JSON 32 KB. Tag trees allow at most depth 32 and
reject cycles/dangling parents. IDs, page tokens, query length, and thumbnail URLs are validated in
`src/shared/youtube/validate.ts`.

## HTTP surface

Every route is mounted below `/api/youtube` and requires an authenticated session. Setting writes
and connection tests additionally require the owner role.

- Upstream proxy: `GET /discover` (popular when `q` is absent, search when `q` is present),
  `GET /channels/:id`, `GET /channels/:id/videos`, `GET /channels/:id/playlists`,
  `GET /playlists/:id`, `GET /playlists/:id/videos`, `GET /videos/:id`, `GET /videos/:id/comments`.
  Upstream requests enforce timeouts, response-size caps, no redirects, and quota reservation.
- Library: `GET /library`, `PUT/DELETE /library/videos/:id`, `PUT/DELETE /library/channels/:id`,
  `PATCH /library/channels/order`, `PUT/DELETE /library/playlists/:id`,
  `PATCH /library/playlists/order`, `POST /library/tags`,
  `PATCH/DELETE /library/tags/:id`, `PATCH /library/tags/order`.
- Feed: `GET /feed` reads channel RSS feeds server-side with allowlisted request limits.
- Quota: `GET /quota` returns today's ledger, endpoint breakdown, limits, and recent history.
- Settings: `GET /settings`, `PUT /settings` (owner), `POST /settings/test` (owner).
- Media: `GET /media/thumbnail/:id`, `GET /media/channel/:id`,
  `GET /media/avatar?url=...`, `GET /media/image?url=...`.

## Media cache keys and allowlists

Thumbnails are fetched only from `i.ytimg.com` (or the configured image base); channel icons and
comment avatars only from `yt3.googleusercontent.com` / `yt3.ggpht.com`; preview images also allow
`i.ytimg.com`. URL-based proxies require `https`, reject credentials, and cache under hashed keys so
only the exact source reuses an entry.

| Kind | R2 key |
| --- | --- |
| Video thumbnail | `YouTube/images/thumbnails/<videoId>.jpg` |
| Saved channel icon | `YouTube/icons/channels/<channelId>.jpg` |
| Comment avatar | `YouTube/images/avatars/<sha256(canonicalUrl)>.jpg` |
| Preview / fallback image | `YouTube/images/previews/<sha256(canonicalUrl)>.jpg` |

Images are size-capped at 2 MB and must be JPEG/PNG/WebP/GIF; cached entries carry an `ETag` and
answer a matching `If-None-Match` with `304 Not Modified`. Without R2 the image is still proxied but
not persisted.

## Tables

- `youtube_tags` — per-user tag tree (`parent_id`, `sort_order`, `pinned`, color, name).
- `youtube_videos` — per-user saved videos, metadata JSON, `tag_ids`, flags, notes, timestamps.
- `youtube_channels` — per-user saved channels, metadata JSON, tags, pin/order, notes.
- `youtube_playlists` — per-user saved playlists, metadata JSON, tags, flags/order, notes.
- `youtube_settings` — single row `id = 'instance'` for sealed API key, region override, daily quota.
- `youtube_quota_usage` — deployment-wide daily ledger rows `(date, endpoint)` with units and count.

Retired index cleanup (`idx_youtube_videos_user_channel`) is handled by schema migration version 583
instead of repeating DDL on every schema initialization.

## Backup and restore conventions

The YouTube library participates in the central backup snapshot/bundle as an auxiliary document:

```json
{
  "app": "inkstone",
  "kind": "youtube-library",
  "version": 1,
  "exportedAt": "<ISO timestamp>",
  "tags": [],
  "videos": [],
  "channels": [],
  "playlists": []
}
```

The document is omitted when the user has no saved rows. Validation rejects duplicate IDs, dangling
tag references, cycles, excess depth/counts, and invalid video fields; `liveBroadcastContent` is
preserved round-trip. Restore writes flattened tag/video/channel/playlist statements in batches of at
most `MAX_BATCH_STATEMENTS` statements so a large library fits D1 batch limits; a failed later batch
returns partial counts with `complete: false`, and import routes surface a warning instead of
pretending the restore was complete. Settings, API keys, quota history, and cached images are not
part of library backup/restore.