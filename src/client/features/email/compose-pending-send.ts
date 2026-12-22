import type { EmailScheduledSendState } from '@shared/email/model'

const PENDING_SEND_PREFIX = 'inkstone:email:pending-send:v1:'

export type StoredComposePendingStatus = 'queued' | EmailScheduledSendState

export interface StoredComposePendingSend {
  draftId: string
  jobId: string
  status: StoredComposePendingStatus
  updatedAt: number
}

function storageKey(key: string): string {
  return `${PENDING_SEND_PREFIX}${key}`
}

function isStatus(value: unknown): value is StoredComposePendingStatus {
  return value === 'queued'
    || value === 'cancelled'
    || value === 'sending'
    || value === 'sent'
    || value === 'failed'
    || value === 'unknown'
}

export function readComposePendingSend(key: string): StoredComposePendingSend | null {
  try {
    const raw = localStorage.getItem(storageKey(key))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const value = parsed as Partial<StoredComposePendingSend>
    if (
      typeof value.draftId !== 'string' || !value.draftId
      || typeof value.jobId !== 'string' || !value.jobId
      || !isStatus(value.status)
      || typeof value.updatedAt !== 'number'
    ) {
      return null
    }
    return {
      draftId: value.draftId,
      jobId: value.jobId,
      status: value.status,
      updatedAt: value.updatedAt,
    }
  } catch (error) {
    console.warn('[inkstone] Email pending send could not be read:', error instanceof Error ? error.message : error)
    return null
  }
}

export function writeComposePendingSend(key: string, pending: StoredComposePendingSend): boolean {
  try {
    localStorage.setItem(storageKey(key), JSON.stringify(pending))
    return true
  } catch (error) {
    console.warn('[inkstone] Email pending send could not be persisted:', error instanceof Error ? error.message : error)
    return false
  }
}

export function removeComposePendingSend(key: string): boolean {
  try {
    localStorage.removeItem(storageKey(key))
    return true
  } catch (error) {
    console.warn('[inkstone] Email pending send could not be cleared:', error instanceof Error ? error.message : error)
    return false
  }
}