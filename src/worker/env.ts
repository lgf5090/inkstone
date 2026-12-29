
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import type { ProjectRealtimeEntity } from '@shared/types'

export interface Env {

  DB: D1Database

  ASSETS: Fetcher

  FILES?: R2Bucket

  FILES_KV?: KVNamespace

  IMAGES?: ImagesBinding

  R2_PUBLIC_URL?: string
  TG_BOT_TOKEN?: string
  TG_CHAT_ID?: string
  TG_PROXY_URL?: string
  S3_ACCESS_KEY_ID?: string
  S3_SECRET_ACCESS_KEY?: string
  S3_REGION?: string
  S3_BUCKET_NAME?: string
  S3_ENDPOINT?: string
  S3_PATH_STYLE?: string
  S3_CDN_DOMAIN?: string
  S3_USER_AGENT?: string
  DISCORD_BOT_TOKEN?: string
  DISCORD_CHANNEL_ID?: string
  DISCORD_PROXY_URL?: string
  DISCORD_IS_NITRO?: string
  HF_TOKEN?: string
  HF_REPO?: string
  HF_PRIVATE?: string
  WEBDAV_BASE_URL?: string
  WEBDAV_USERNAME?: string
  WEBDAV_PASSWORD?: string
  WEBDAV_PUBLIC_URL?: string
  WEBDAV_HEADERS?: string
  WEBDAV_CREATE_DIRECTORY?: string

  OAUTH_KV: KVNamespace

  OAUTH_PROVIDER?: OAuthHelpers

  /** Signs the daily visitor-fingerprint salt; without it no fingerprint is recorded. */
  SHORTLINKS_SECRET?: string

  /** Cloudflare OAuth client id. Unset disables the OAuth connect flow. */
  CF_OAUTH_CLIENT_ID?: string

  /** Cloudflare OAuth client secret. Optional for a public PKCE client; never sent to the browser. */
  CF_OAUTH_CLIENT_SECRET?: string

  /** Public origin used for the Cloudflare OAuth callback. Unset uses the request origin. */
  CF_OAUTH_REDIRECT_BASE?: string

  /** Click-detail retention in days; unset keeps the default, `0` disables the sweep. */
  SHORTLINKS_CLICK_RETENTION_DAYS?: string

  SYNC_HUB?: DurableObjectNamespace

  CREDENTIAL_VAULT?: DurableObjectNamespace

  WEBSSH_SESSION?: DurableObjectNamespace

  /**
   * Development-only escape hatch for the WebSSH outbound gate. `1` or `true` lets a local
   * `wrangler dev` connect to a private or loopback address. Request-facing gates reject an armed
   * switch on a non-local origin, and port 25 and Cloudflare's own ranges stay blocked either way.
   */
  WEBSSH_DEV_ALLOW_PRIVATE_HOSTS?: string

  /** Optional DNS-over-HTTPS endpoint for the WebSSH target resolver; must be https. */
  WEBSSH_DOH_URL?: string

  /**
   * Comma-separated IPv4/IPv6 addresses or CIDR ranges of reverse proxies a self-hosted deployment
   * trusts. Unset (the default) keeps every client without a Cloudflare `cf` object on the shared
   * `local` throttle key; setting it lets `X-Forwarded-For` supply a per-client key. Only declare
   * ranges that actually terminate inbound traffic — a spoofable header on these ranges sets the key.
   */
  TRUSTED_PROXY_CIDRS?: string

  /** Optional default password for navigation categories that choose "use default". Set as a secret. */
  NAV_DEFAULT_CATEGORY_PASSWORD?: string

  CERTHUB_DCV_ZONE?: string

  CERTHUB_DCV_ZONE_ID?: string

  CERTHUB_DCV_TOKEN?: string

  CERTHUB_DCV_EMAIL?: string

  CERTHUB_GTS_EAB_KID?: string

  CERTHUB_GTS_EAB_HMAC?: string

  CERTHUB_ZEROSSL_EAB_KID?: string

  CERTHUB_ZEROSSL_EAB_HMAC?: string

  CERTHUB_SSLCOM_EAB_KID?: string

  CERTHUB_SSLCOM_EAB_HMAC?: string

  CERTHUB_ACME_DIRECTORY?: string

  CERTHUB_ALLOW_INSECURE_ACME?: string

  CERTHUB_DOH_ENDPOINT?: string

  CERTHUB_TURNSTILE_SECRET?: string

  CERTHUB_TURNSTILE_SITE_KEY?: string

  CERTHUB_ALLOW_STAGING?: string

  APP_NAME?: string

  PUBLIC_URL?: string

  /**
   * The local gate for the self-hosted AI gateway, in neurons per account/day. Unset means the 9,500
   * safety threshold; it never exceeds the 10,000 hard limit. A local verification run may set it to
   * a tiny number to prove the gate stops concurrent requests.
   */
  AI_GATEWAY_NEURON_LIMIT?: string

  /** TTL for stored Responses objects, in hours. Default 168 (7 days); 0 keeps them forever. */
  AI_GATEWAY_RESPONSE_TTL_HOURS?: string

  /** Largest serialised Responses object the gateway will store, in bytes. Default 512 KiB. */
  AI_GATEWAY_RESPONSE_MAX_BYTES?: string

  /** TTL for gateway-generated images, in hours. Default 168 (7 days); 0 keeps them forever. */
  AI_GATEWAY_IMAGE_TTL_HOURS?: string

  /** Shared secret the blog Worker sends on public blog reads; required outside local dev. */
  BLOG_PROXY_KEY?: string

  /** Public blog origin used for links and cache purge. */
  BLOG_PUBLIC_ORIGIN?: string

  /** HMAC secret for the blog Worker's cache purge endpoint. */
  BLOG_PURGE_SECRET?: string

  /** HMAC secret for protected-post unlock tokens; unset disables the unlock endpoint. */
  BLOG_UNLOCK_SECRET?: string

  /** Optional public base for the versioned reading runtime. */
  BLOG_RUNTIME_PUBLIC_URL?: string

  SETUP_TOKEN?: string

  DO_AUTH_KEY?: string

  /**
   * The VAPID key pair Web Push is signed with, both set as secrets (`wrangler secret put`), never in a
   * config file. The public half is the base64url of an uncompressed P-256 point and is handed to browsers;
   * the private half is its JWK and leaves this process only inside a signed claim. With either unset, the
   * push routes say so instead of pretending a send happened — see `assistant/push.ts`.
   */
  VAPID_PUBLIC_KEY?: string

  VAPID_PRIVATE_KEY?: string

  /**
   * The contact a push service may reach for abuse reports, as a `mailto:` or `https:` value. Optional: a
   * deployment that leaves it unset signs a claim without a subject.
   */
  VAPID_SUBJECT?: string

  /**
   * Comma-separated bare provider hosts added to CSP `connect-src`, for a deployment whose readers
   * call an AI endpoint of their own. Optional; blank keeps the built-in preset hosts.
   */
  AI_CONNECT_HOSTS?: string

  /**
   * A public HTTPS base for a self-hosted Netease API, used when the native client cannot reach the
   * upstream from this deployment. Optional: unset keeps every request on the native path.
   */
  MUSIC_UPSTREAM_API?: string

  /** Opt-in switches for unofficial content sources; unset keeps them disabled. */
  MUSIC_ENABLE_QQ?: string
  MUSIC_ENABLE_KUGOU?: string
  /** Official public sources Kuwo and Migu; default enabled, set to '0' to disable. */
  MUSIC_ENABLE_KUWO?: string
  MUSIC_ENABLE_MIGU?: string
  MUSIC_ENABLE_BILIBILI?: string
  MUSIC_ENABLE_SUBSONIC?: string
  MUSIC_ENABLE_RECOGNITION?: string
  /** Optional external transcoder HTTP executor; absent means transcoding is explicitly unsupported. */
  MUSIC_TRANSCODE_WORKER_URL?: string
  MUSIC_TRANSCODE_WORKER_SECRET?: string
  /** HMAC secret for opt-in public playlist stream tokens; falls back to SHORTLINKS_SECRET when present. */
  MUSIC_SHARE_SECRET?: string
  /** Extra comma-separated bare CDN suffixes trusted by the stream/cover proxy. */
  MUSIC_CDN_SUFFIXES?: string

  /**
   * Comma-separated bare image hosts the cover proxy may relay in addition to the Netease CDN,
   * for deployments whose saved tracks or playlists name another public cover host. Optional;
   * blank leaves only the built-in provider CDN image hosts.
   */
  MUSIC_COVER_HOSTS?: string
  /** Exact origin allowlist for self-hosted HTTP custom resolvers, e.g. http://192.168.1.10:8080. */
  MUSIC_ALLOW_INSECURE_RESOLVER_ORIGIN?: string

  /**
   * Minimum log level emitted by the Worker logger: `debug`, `info`, `warn` (default), `error` or
   * `silent`. Unset or unknown values keep warnings and errors.
   */
  LOG_LEVEL?: string

  /**
   * YouTube Data API v3 key, set as a secret (`wrangler secret put`). With it unset the YouTube
   * app still opens its saved library, and every upstream route answers 503.
   */
  YOUTUBE_API_KEY?: string

  /** A proxy base for the YouTube Data API; must be https and carries no query or credentials. */
  YOUTUBE_API_BASE?: string

  /** A proxy base for video thumbnails; https, or loopback http for a local adapter. */
  YOUTUBE_IMAGE_BASE?: string

  /** Last.fm desktop-application credentials; both are server secrets and required together. */
  LASTFM_API_KEY?: string

  LASTFM_API_SECRET?: string

  /** The two-letter region `mostPopular` should describe; unset leaves the upstream default. */
  YOUTUBE_REGION_CODE?: string

  /** The deployment's own daily unit budget, which may be below Google's own 10,000. */
  YOUTUBE_DAILY_QUOTA?: string

  /** The per-account download queue; optional so a deployment without R2 can omit it. */
  MUSIC_QUEUE?: DurableObjectNamespace
  SUBAGENT?: DurableObjectNamespace
  /** Icon conversion queue; optional so a deployment without Queues falls back to browser conversion. */
  ICONS_JOBS?: Queue

  /** The cross-isolate limiter counter for public playlist links and music write budgets; optional so a small deployment falls back to isolate budgets. */
  MUSIC_SHARE_LIMITER?: DurableObjectNamespace

  /** The cross-isolate GitHub request counter; optional, falls back to the isolate-local budget. */
  GITHUB_LIMITER?: DurableObjectNamespace
  /** GitHub OAuth App client id used for Device Flow; unset hides the flow. */
  GITHUB_OAUTH_CLIENT_ID?: string

  /** The cross-isolate Xget proxy counter; optional, falls back to the bounded isolate-local budget. */
  XGET_LIMITER?: DurableObjectNamespace

  /**
   * The bare domain Email Routing delivers to this Worker, as in `mail.example.com`. Optional: with
   * it unset no address can be formed, so the mail-token routes answer 503 and inbound mail is
   * dropped. Set it as a plain variable, not a secret — it is printed in every address.
   */
  MAIL_DOMAIN?: string

  /** Workers AI binding for semantic search; optional so AI search degrades gracefully. */
  AI?: {
    run: <T = unknown>(model: string, inputs: unknown) => Promise<T>
  }

  EMAIL?: SendEmail

  EMAIL_MAILBOX?: DurableObjectNamespace

  EMAIL_DOMAINS?: string

  EMAIL_ADDRESSES?: string

  /**
   * Google Calendar OAuth client. Both halves are server secrets; with either unset the calendar
   * sign-in route answers 503 instead of sending the reader to an authorization page that cannot
   * come back. Plain CalDAV connections do not need them.
   */
  GOOGLE_CLIENT_ID?: string

  GOOGLE_CLIENT_SECRET?: string

  /** Microsoft Graph OAuth client, with the same all-or-nothing rule as the Google pair. */
  OUTLOOK_CLIENT_ID?: string

  OUTLOOK_CLIENT_SECRET?: string

  OUTLOOK_GRAPH_API_BASE?: string

  /**
   * The public origin the OAuth callback is registered under, as in `https://notes.example.com`.
   * Optional: unset uses the origin of the request that started the flow. The callback path itself
   * is fixed at `/api/calendar/oauth/callback`.
   */
  CALENDAR_OAUTH_REDIRECT_BASE?: string
}

export interface DatabaseState {
  ftsEnabled: boolean
}


export interface Variables {

  database: DatabaseState
  userId: string
  /** Set only when the request authenticated with a navigation API token. */
  navTokenScope?: 'read' | 'read_write'
  /** Set only when the request authenticated with a Memos access token rather than a session. */
  memoPatId?: string
  memoPatScope?: 'read' | 'memos' | 'owner'
  /** Set only when the request authenticated with a project API token rather than a session. */
  projectTokenId?: string
  certhubApiTokenId?: string
  certhubApiUserId?: string
  projectAuditInput?: unknown
  projectAuditBefore?: Array<{
    entity: 'board' | 'card' | 'comment' | 'content' | 'view'
    id: string
    value: Record<string, unknown> | null
  }>
  projectWriteTarget?: {
    boardId: string
    path: string
    targetId: string
    entity: ProjectRealtimeEntity
    cardId?: string
  }
  projectWriteNow?: number
  projectWritePayload?: Record<string, unknown> | null

  sessionId: string

  user: {
    id: string
    username: string
    login: string
    name: string
    avatarUrl: string
    role: 'owner' | 'member'
    createdAt: number
    settingsRaw: string
  }
}

export type AppBindings = { Bindings: Env; Variables: Variables }
