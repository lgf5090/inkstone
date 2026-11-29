import { useEffect, useState } from 'react'
import type { MemoCommentInput, MemoCreateInput, MemoPatchInput } from '@shared/memos/types'
import { ApiError } from '../../lib/api'
import { randomLocalId } from '../../lib/random-id'
import { t } from '../../lib/i18n'
import { useSession } from '../../store/session'
import { useUi } from '../../store/ui'
import { memosApi } from './api'
import { bump } from './events'

interface BaseOperation {
  id: string
  createdAt: number
}

interface CreateOperation extends BaseOperation {
  kind: 'create'
  payload: MemoCreateInput & { id: string }
}

interface PatchOperation extends BaseOperation {
  kind: 'patch'
  memoId: string
  payload: MemoPatchInput
}

interface CommentOperation extends BaseOperation {
  kind: 'comment'
  memoId: string
  payload: MemoCommentInput
}

type MemoOperation = CreateOperation | PatchOperation | CommentOperation

const OUTBOX_EVENT = 'inkstone:memos-outbox'
const MAX_OPERATIONS = 200
let flushing: Promise<void> | null = null

function storageKey(userId: string): string {
  return `inkstone.memos.outbox.v1.${userId}`
}

function readOperations(userId: string): MemoOperation[] {
  try {
    const raw = localStorage.getItem(storageKey(userId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((entry): entry is MemoOperation => Boolean(entry && typeof entry === 'object' && 'kind' in entry)) : []
  } catch (error) {
    console.warn('[inkstone] Memo outbox could not be read', error)
    return []
  }
}

function writeOperations(userId: string, operations: MemoOperation[]): boolean {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(operations))
  } catch (error) {
    console.warn('[inkstone] Memo outbox could not be written', error)
    useUi.getState().toast({ title: t('memos.outbox.storage_failed'), tone: 'danger' })
    return false
  }
  window.dispatchEvent(new Event(OUTBOX_EVENT))
  return true
}

export function isRetryableMemoError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500)
}

export function enqueueMemoOperation(
  operation: Omit<CreateOperation, 'id' | 'createdAt'>
    | Omit<PatchOperation, 'id' | 'createdAt'>
    | Omit<CommentOperation, 'id' | 'createdAt'>,
  userId = useSession.getState().user?.id ?? 'guest',
): boolean {
  const operations = readOperations(userId)
  if (operation.kind === 'patch') {
    const index = operations.findIndex((entry) => entry.kind === 'patch' && entry.memoId === operation.memoId)
    if (index >= 0) {
      const current = operations[index] as PatchOperation
      operations[index] = {
        ...current,
        payload: { ...current.payload, ...operation.payload, rev: current.payload.rev ?? operation.payload.rev },
      }
      return writeOperations(userId, operations)
    }
  }
  if (operations.length >= MAX_OPERATIONS) {
    useUi.getState().toast({ title: t('memos.outbox.full'), tone: 'danger' })
    return false
  }
  operations.push({ ...operation, id: randomLocalId('memo-outbox'), createdAt: Date.now() } as MemoOperation)
  return writeOperations(userId, operations)
}

export function memoOutboxCount(userId: string): number {
  return readOperations(userId).length
}

async function deliver(operation: MemoOperation): Promise<void> {
  switch (operation.kind) {
    case 'create':
      await memosApi.create(operation.payload)
      bump('list')
      bump('detail')
      bump('stats')
      return
    case 'patch':
      await memosApi.patch(operation.memoId, operation.payload)
      bump('list')
      bump('detail')
      bump('stats')
      return
    case 'comment':
      await memosApi.comments.create(operation.memoId, operation.payload)
      bump('list')
      bump('detail')
      bump('stats')
  }
}

export async function flushMemoOutbox(userId: string): Promise<void> {
  if (flushing) return flushing
  flushing = (async () => {
    const operations = readOperations(userId)
    for (const operation of operations) {
      try {
        await deliver(operation)
        writeOperations(userId, readOperations(userId).filter((entry) => entry.id !== operation.id))
      } catch (error) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
          writeOperations(userId, readOperations(userId).filter((entry) => entry.id !== operation.id))
          useUi.getState().toast({
            title: t('memos.outbox.rejected'),
            description: error.message,
            tone: 'danger',
          })
          continue
        }
        break
      }
    }
  })().finally(() => {
    flushing = null
  })
  return flushing
}

export function useMemoOutbox(userId: string | null): number {
  const [count, setCount] = useState(() => userId ? memoOutboxCount(userId) : 0)
  useEffect(() => {
    if (!userId) {
      setCount(0)
      return
    }
    const update = (): void => setCount(memoOutboxCount(userId))
    const flush = (): void => {
      update()
      if (navigator.onLine) void flushMemoOutbox(userId)
    }
    update()
    window.addEventListener(OUTBOX_EVENT, update)
    window.addEventListener('online', flush)
    window.addEventListener('focus', flush)
    const timer = window.setInterval(flush, 30_000)
    return () => {
      window.removeEventListener(OUTBOX_EVENT, update)
      window.removeEventListener('online', flush)
      window.removeEventListener('focus', flush)
      window.clearInterval(timer)
    }
  }, [userId])
  return count
}
