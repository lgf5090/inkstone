import type { Env } from '../env'
import { ApiError } from './errors'

const VAULT_NAME = 'primary'
const VAULT_ORIGIN = 'https://credential-vault.internal'

/**
 * Characters a vault ciphertext occupies for a plaintext of `plaintextBytes`: the `v1.` prefix plus
 * base64url of a 12-byte IV, the plaintext and a 16-byte GCM tag.
 */
export function ciphertextCharsFor(plaintextBytes: number): number {
  return 3 + Math.ceil((12 + plaintextBytes + 16) / 3) * 4
}

/**
 * `JSON.stringify` wraps a lone string field as `{"<key>":"…"}`; `payload` is the longest field name
 * any scope here uses, so this covers every record handed to the vault as a single string field.
 */
export const LONE_STRING_FIELD_JSON_BYTES = 16

/**
 * The guard that suits the small credentials nearly every scope stores. A scope whose vault field cap
 * is wider passes its own, or this guard would refuse a value the vault accepts and the write would
 * fail with an error that points at the wrong thing.
 */
const DEFAULT_MAX_CIPHERTEXT_CHARS = 24 * 1024

export class CryptoUnavailableError extends ApiError {
  /**
   * The default sentence is about the one thing only the operator can fix: no binding at all. A caller
   * that got an answer and did not like it passes its own sentence instead — a refusal and an absent
   * binding are different failures, and reporting a refusal as "the binding is missing" sends whoever
   * reads it looking in the wrong place. Neither message carries the value that was being stored.
   */
  constructor(reason?: string) {
    super(
      503,
      'server_misconfigured',
      reason ?? 'The server is missing the CREDENTIAL_VAULT Durable Object binding and cannot store sensitive credentials safely',
    )
    this.name = 'CryptoUnavailableError'
  }
}

export async function encryptCredential(
  env: Env,
  scope: string,
  value: unknown,
  maxCiphertextChars = DEFAULT_MAX_CIPHERTEXT_CHARS,
): Promise<string> {
  const response = await vaultRequest(env, '/encrypt', { scope, value })
  if (!response.ok) {
    throw new CryptoUnavailableError(
      `The credential vault refused to store this configuration (${response.status}). The ${scope.split(':')[0]} scope's fields are not what it accepts.`,
    )
  }
  const body: unknown = await response.json().catch(() => null)
  const ciphertext = readStringField(body, 'ciphertext')
  if (!ciphertext || ciphertext.length > maxCiphertextChars) throw new CryptoUnavailableError('The credential vault answered without a ciphertext.')
  return ciphertext
}

export async function decryptCredential(env: Env, scope: string, stored: string): Promise<unknown> {
  try {
    const response = await vaultRequest(env, '/decrypt', { scope, ciphertext: stored })
    if (response.status === 422) return null
    if (!response.ok) throw new CryptoUnavailableError()
    const body: unknown = await response.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('value' in body)) return null
    return (body as { value: unknown }).value
  } catch (error) {
    if (error instanceof CryptoUnavailableError) throw error
    throw new CryptoUnavailableError()
  }
}

export async function vaultRequest(
  env: Env,
  path: '/encrypt' | '/decrypt' | '/calendar-oauth/refresh',
  body: unknown,
  objectName = VAULT_NAME,
): Promise<Response> {
  if (!env.CREDENTIAL_VAULT) throw new CryptoUnavailableError()
  try {
    const id = env.CREDENTIAL_VAULT.idFromName(objectName)
    return await env.CREDENTIAL_VAULT.get(id).fetch(`${VAULT_ORIGIN}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(env.DO_AUTH_KEY ? { 'X-Inkstone-Internal': env.DO_AUTH_KEY } : {}),
      },
      body: JSON.stringify(body),
    })
  } catch (error) {
    if (error instanceof CryptoUnavailableError) throw error
    throw new CryptoUnavailableError()
  }
}

export function readStringField(value: unknown, key: string): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'string' ? field : null
}
