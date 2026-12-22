import type { Env } from '../env'
import { isValidId } from './id'
import { LONE_STRING_FIELD_JSON_BYTES, ciphertextCharsFor, decryptCredential, encryptCredential } from './crypto-vault'

/**
 * The vault caps each scope's fields at `MAX_FIELD_LENGTH`, so these three are the widths the vault
 * accepts. The ciphertexts they produce are wider still, which is why the read path needs its own
 * bound rather than reusing the field cap.
 */
const APITESTER_STATE_FIELD_MAX = 1_400_000
const APITESTER_HISTORY_FIELD_MAX = 64_000
const APITESTER_WS_FIELD_MAX = 16_000

const APITESTER_STATE_CIPHERTEXT_MAX = ciphertextCharsFor(LONE_STRING_FIELD_JSON_BYTES + APITESTER_STATE_FIELD_MAX)
const APITESTER_HISTORY_CIPHERTEXT_MAX = ciphertextCharsFor(LONE_STRING_FIELD_JSON_BYTES + APITESTER_HISTORY_FIELD_MAX)
const APITESTER_WS_CIPHERTEXT_MAX = ciphertextCharsFor(LONE_STRING_FIELD_JSON_BYTES + APITESTER_WS_FIELD_MAX)

export async function encryptApiTesterState(env: Env, workspaceId: string, blob: string): Promise<string> {
  if (!isValidId(workspaceId) || !blob || blob.length > APITESTER_STATE_FIELD_MAX) {
    throw new Error('invalid_apitester_state')
  }
  return encryptCredential(env, `apitester:${workspaceId}`, { blob }, APITESTER_STATE_CIPHERTEXT_MAX)
}

export async function decryptApiTesterState(env: Env, workspaceId: string, stored: string): Promise<string | null> {
  if (!isValidId(workspaceId) || stored.length > APITESTER_STATE_CIPHERTEXT_MAX) return null
  const value = await decryptCredential(env, `apitester:${workspaceId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const blob = (value as Record<string, unknown>).blob
  return typeof blob === 'string' && blob.length > 0 && blob.length <= APITESTER_STATE_FIELD_MAX ? blob : null
}

export async function encryptApiTesterHistory(env: Env, historyId: string, blob: string): Promise<string> {
  if (!isValidId(historyId) || !blob || blob.length > APITESTER_HISTORY_FIELD_MAX) {
    throw new Error('invalid_apitester_history')
  }
  return encryptCredential(env, `apitester-history:${historyId}`, { blob }, APITESTER_HISTORY_CIPHERTEXT_MAX)
}

export async function decryptApiTesterHistory(env: Env, historyId: string, stored: string): Promise<string | null> {
  if (!isValidId(historyId) || stored.length > APITESTER_HISTORY_CIPHERTEXT_MAX) return null
  const value = await decryptCredential(env, `apitester-history:${historyId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const blob = (value as Record<string, unknown>).blob
  return typeof blob === 'string' && blob.length > 0 && blob.length <= APITESTER_HISTORY_FIELD_MAX ? blob : null
}

const APITESTER_FILE_KEY_MAX = 256

export async function encryptApiTesterFileKey(env: Env, fileId: string, key: string): Promise<string> {
  if (!isValidId(fileId) || !key || key.length > APITESTER_FILE_KEY_MAX) {
    throw new Error('invalid_apitester_file_key')
  }
  return encryptCredential(env, `apitester-file:${fileId}`, { key })
}

export async function decryptApiTesterFileKey(env: Env, fileId: string, stored: string): Promise<string | null> {
  if (!isValidId(fileId) || stored.length > APITESTER_FILE_KEY_MAX * 4) return null
  const value = await decryptCredential(env, `apitester-file:${fileId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const key = (value as Record<string, unknown>).key
  return typeof key === 'string' && key.length > 0 && key.length <= APITESTER_FILE_KEY_MAX ? key : null
}

export async function encryptApiTesterWsTicket(env: Env, ticketId: string, payload: string): Promise<string> {
  if (!isValidId(ticketId) || !payload || payload.length > APITESTER_WS_FIELD_MAX) {
    throw new Error('invalid_apitester_ws_ticket')
  }
  return encryptCredential(env, `apitester-ws:${ticketId}`, { payload }, APITESTER_WS_CIPHERTEXT_MAX)
}

export async function decryptApiTesterWsTicket(env: Env, ticketId: string, stored: string): Promise<string | null> {
  if (!isValidId(ticketId) || stored.length > APITESTER_WS_CIPHERTEXT_MAX) return null
  const value = await decryptCredential(env, `apitester-ws:${ticketId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const payload = (value as Record<string, unknown>).payload
  return typeof payload === 'string' && payload.length > 0 && payload.length <= APITESTER_WS_FIELD_MAX ? payload : null
}
