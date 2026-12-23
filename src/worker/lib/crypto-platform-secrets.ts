import type { Env } from '../env'
import { isValidId } from './id'
import { decryptCredential, encryptCredential } from './crypto-vault'

/**
 * One Cloudflare account's credential bundle.
 *
 * The ciphertext is stored in R2 (`cloudflare/txt/accounts/<id>.txt`), so this is the only place the
 * plaintext exists: it is opened for one upstream call, or returned by the reveal route after the
 * reader proves the current account password again. The scope is the account row's own generated id,
 * so a bundle copied onto another row cannot be decrypted with that row's key.
 */
const CLOUDFLARE_CREDENTIAL_MAX: Readonly<Record<string, number>> = {
  api_token: 4 * 1024,
  api_key: 4 * 1024,
  oauth_refresh_token: 8 * 1024,
  oauth_expires_at: 20,
  oauth_scope: 4 * 1024,
  oauth_token_type: 32,
}

export async function encryptCloudflareAccountSecret(
  env: Env,
  accountId: string,
  record: Record<string, string>,
): Promise<string> {
  if (!isValidId(accountId)) throw new Error('invalid_cloudflare_credential')
  const entries = Object.entries(record)
  if (entries.length < 1 || entries.length > Object.keys(CLOUDFLARE_CREDENTIAL_MAX).length) {
    throw new Error('invalid_cloudflare_credential')
  }
  for (const [key, value] of entries) {
    const max = CLOUDFLARE_CREDENTIAL_MAX[key]
    if (!max) throw new Error('invalid_cloudflare_credential')
    if (typeof value !== 'string' || value.length < 1 || value.length > max) {
      throw new Error('invalid_cloudflare_credential')
    }
  }
  return encryptCredential(env, `cloudflare-account:${accountId}`, record)
}

export async function decryptCloudflareAccountSecret(
  env: Env,
  accountId: string,
  stored: string,
): Promise<Record<string, string> | null> {
  if (!isValidId(accountId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `cloudflare-account:${accountId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const out: Record<string, string> = {}
  // Legacy bundles may still carry a `password` field; it is read as absent so the next write drops it.
  for (const key of Object.keys(CLOUDFLARE_CREDENTIAL_MAX)) {
    const field = record[key]
    if (field === undefined) continue
    if (typeof field !== 'string' || field.length < 1 || field.length > CLOUDFLARE_CREDENTIAL_MAX[key]) return null
    out[key] = field
  }
  return Object.keys(out).length > 0 ? out : null
}

/**
 * One MCP server's outbound OAuth material.
 *
 * Scoped to the server's own id rather than to the account, because the thing being kept is not this
 * reader's credential in general but a token one third party minted for one resource: a ciphertext written
 * into another server's row then fails to decrypt instead of leaking a bearer across two issuers.
 *
 * The payload is opaque to the vault — one field, whatever the authorization server handed back — so a
 * large JWT from a large identity provider does not have to be truncated to fit.
 */
export async function encryptMcpOAuth(env: Env, serverId: string, payload: unknown): Promise<string> {
  if (!isValidId(serverId)) throw new Error('invalid_mcp_credential')
  return encryptCredential(env, `mcp:${serverId}`, { blob: JSON.stringify(payload ?? {}) })
}

export async function decryptMcpOAuth<T>(env: Env, serverId: string, stored: string): Promise<T | null> {
  if (!isValidId(serverId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `mcp:${serverId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const blob = (value as Record<string, unknown>).blob
  if (typeof blob !== 'string') return null
  try {
    return JSON.parse(blob) as T
  } catch {
    return null
  }
}

/**
 * One subscription channel's configuration.
 *
 * A channel's settings are a bundle — a bot token beside a chat id, a webhook beside a parse mode — and
 * none of them is ever queried, so the whole object is sealed as one ciphertext rather than spread over
 * columns where a backup or a log line could pick a secret up. The scope is the row's own id, which is
 * what keeps one channel's ciphertext from decrypting under another's.
 */
export async function encryptChannelConfig(env: Env, id: string, config: Record<string, unknown>): Promise<string> {
  if (!isValidId(id)) throw new Error('invalid_channel_credential')
  return encryptCredential(env, `channel:${id}`, config)
}

export async function decryptChannelConfig(
  env: Env,
  id: string,
  stored: string,
): Promise<Record<string, unknown> | null> {
  if (!isValidId(id) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `channel:${id}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/**
 * One memo webhook's signing secret.
 *
 * The scope is the webhook's own row id so a ciphertext moved into another row cannot be read back out,
 * and the prefix is checked on both directions because the string doubles as the HMAC key material:
 * a value that is not a webhook secret would sign deliveries with the wrong bytes.
 */
export async function encryptMemoWebhookSecret(env: Env, webhookId: string, secret: string): Promise<string> {
  if (!isValidId(webhookId) || !isMemoWebhookSecret(secret)) throw new Error('invalid_memo_webhook_credential')
  return encryptCredential(env, `memo-webhook:${webhookId}`, { secret })
}

export async function decryptMemoWebhookSecret(env: Env, webhookId: string, stored: string): Promise<string | null> {
  if (!isValidId(webhookId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `memo-webhook:${webhookId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const secret = (value as Record<string, unknown>).secret
  return isMemoWebhookSecret(secret) ? secret : null
}

function isMemoWebhookSecret(value: unknown): value is string {
  return typeof value === 'string'
    && value.startsWith('whsec_')
    && value.length > 'whsec_'.length
    && value.length <= 512
}

export async function encryptNoteWebhookSecret(env: Env, webhookId: string, secret: string): Promise<string> {
  if (!isValidId(webhookId) || !isNoteWebhookSecret(secret)) throw new Error('invalid_note_webhook_credential')
  return encryptCredential(env, `note-webhook:${webhookId}`, { secret })
}

export async function decryptNoteWebhookSecret(env: Env, webhookId: string, stored: string): Promise<string | null> {
  if (!isValidId(webhookId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `note-webhook:${webhookId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const secret = (value as Record<string, unknown>).secret
  return isNoteWebhookSecret(secret) ? secret : null
}

function isNoteWebhookSecret(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('whsec_') && value.length > 'whsec_'.length && value.length <= 512
}

export async function encryptProjectIntegrationConfig(env: Env, id: string, config: Record<string, string>): Promise<string> {
  if (!isValidId(id) || Object.keys(config).length === 0 || Object.keys(config).length > 16) {
    throw new Error('invalid_project_integration_credential')
  }
  return encryptCredential(env, `project-integration:${id}`, config)
}

export async function decryptProjectIntegrationConfig(env: Env, id: string, stored: string): Promise<Record<string, string> | null> {
  if (!isValidId(id) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `project-integration:${id}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value)
  if (entries.length === 0 || entries.length > 16) return null
  return Object.fromEntries(entries.filter((entry): entry is [string, string] => typeof entry[1] === 'string')) as Record<string, string>
}

export async function encryptProjectWebhookSecret(env: Env, webhookId: string, secret: string): Promise<string> {
  const scope = projectWebhookCredentialScope(webhookId)
  if (!scope || !isProjectWebhookSecret(secret)) throw new Error('invalid_project_webhook_credential')
  return encryptCredential(env, `project-webhook:${scope}`, { secret })
}

export async function decryptProjectWebhookSecret(env: Env, webhookId: string, stored: string): Promise<string | null> {
  const scope = projectWebhookCredentialScope(webhookId)
  if (!scope || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `project-webhook:${scope}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const secret = (value as Record<string, unknown>).secret
  return isProjectWebhookSecret(secret) ? secret : null
}

function projectWebhookCredentialScope(webhookId: string): string | null {
  const scope = webhookId.slice(1)
  return webhookId.length === 27 && isValidId(scope) ? scope : null
}

function isProjectWebhookSecret(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('whsec_') && value.length > 'whsec_'.length && value.length <= 512
}

export async function encryptCerthubAccountKey(env: Env, accountId: string, privateKey: string): Promise<string> {
  if (!isValidId(accountId) || !isPrivateKeyPem(privateKey)) throw new Error('invalid_certhub_credential')
  return encryptCredential(env, `certhub-account:${accountId}`, { privateKey })
}

export async function decryptCerthubAccountKey(env: Env, accountId: string, stored: string): Promise<string | null> {
  if (!isValidId(accountId) || !stored || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `certhub-account:${accountId}`, stored)
  const privateKey = isPlainRecord(value) ? value.privateKey : null
  return isPrivateKeyPem(privateKey) ? privateKey : null
}

export async function encryptCerthubOrderKey(env: Env, orderId: string, privateKey: string): Promise<string> {
  if (!isValidId(orderId) || !isPrivateKeyPem(privateKey)) throw new Error('invalid_certhub_credential')
  return encryptCredential(env, `certhub-order:${orderId}`, { privateKey })
}

export async function decryptCerthubOrderKey(env: Env, orderId: string, stored: string): Promise<string | null> {
  if (!isValidId(orderId) || !stored || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `certhub-order:${orderId}`, stored)
  const privateKey = isPlainRecord(value) ? value.privateKey : null
  return isPrivateKeyPem(privateKey) ? privateKey : null
}

export async function encryptCerthubDeploySecret(env: Env, userId: string, secret: string): Promise<string> {
  if (!isValidId(userId) || secret.length < 16 || secret.length > 256) throw new Error('invalid_certhub_credential')
  return encryptCredential(env, `certhub-deploy:${userId}`, { secret })
}

export async function decryptCerthubDeploySecret(env: Env, userId: string, stored: string): Promise<string | null> {
  if (!isValidId(userId) || !stored || stored.length > 8 * 1024) return null
  const value = await decryptCredential(env, `certhub-deploy:${userId}`, stored)
  const secret = isPlainRecord(value) ? value.secret : null
  return typeof secret === 'string' && secret.length >= 16 && secret.length <= 256 ? secret : null
}

export async function encryptCerthubDnsCredential(
  env: Env,
  providerId: string,
  value: { token: string; email?: string },
): Promise<string> {
  if (!isValidId(providerId) || !value.token || value.token.length > 4096) throw new Error('invalid_certhub_credential')
  return encryptCredential(env, `certhub-dns:${providerId}`, {
    token: value.token,
    ...(value.email ? { email: value.email } : {}),
  })
}

export async function decryptCerthubDnsCredential(
  env: Env,
  providerId: string,
  stored: string,
): Promise<{ token: string; email: string } | null> {
  if (!isValidId(providerId) || !stored || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `certhub-dns:${providerId}`, stored)
  if (!isPlainRecord(value) || typeof value.token !== 'string' || !value.token || value.token.length > 4096) return null
  return { token: value.token, email: typeof value.email === 'string' ? value.email : '' }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isPrivateKeyPem(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 16 * 1024
    && /-----BEGIN (?:ENCRYPTED |RSA |EC )?PRIVATE KEY-----/.test(value)
}
