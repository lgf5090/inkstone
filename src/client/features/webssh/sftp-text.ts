/** Bounded, abortable SFTP reads shared by the editor and AI file dialog. */

import type { WebsshSftpEntry } from '@shared/webssh/types'
import { CLIENT_HEADER } from '@shared/constants'
import { ApiError } from '../../lib/api'
import { t } from '../../lib/i18n'

/** The most a browser-side text surface will hold; larger files stay a download. */
export const SFTP_TEXT_READ_LIMIT = 2 * 1024 * 1024

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError')
}

async function cancelStream(cancel: () => Promise<void> | undefined): Promise<void> {
  try {
    await cancel()
  } catch (error) {
    console.warn('[inkstone] Could not cancel an SFTP response stream:', error)
  }
}

async function binaryRequest(path: string, init: RequestInit): Promise<Response> {
  const response = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: { [CLIENT_HEADER]: '1', ...(init.headers ?? {}) },
  })
  if (response.ok) return response
  let message = response.statusText || t('webssh.error.generic')
  try {
    const payload = await response.json() as { error?: { message?: string } }
    if (payload.error?.message) message = payload.error.message
  } catch {
    // A non-JSON error still has the HTTP status text above.
  }
  throw new ApiError(response.status, 'internal', message)
}

export function downloadSftpBlock(
  sessionId: string,
  path: string,
  offset = 0,
  length?: number,
  signal?: AbortSignal,
): Promise<Response> {
  const search = new URLSearchParams({ path, offset: String(offset) })
  if (length !== undefined) search.set('length', String(length))
  return binaryRequest(`/api/webssh/sessions/${sessionId}/sftp/download?${search.toString()}`, { signal })
}

export function putSftpChunk(
  sessionId: string,
  transferId: string,
  offset: number,
  chunk: Blob,
  signal?: AbortSignal,
): Promise<Response> {
  return binaryRequest(`/api/webssh/sessions/${sessionId}/sftp/uploads/${transferId}`, {
    method: 'PUT',
    headers: { 'x-webssh-offset': String(offset) },
    body: chunk,
    signal,
  })
}

export async function readSftpText(
  sessionId: string,
  entry: WebsshSftpEntry,
  limit = SFTP_TEXT_READ_LIMIT,
  signal?: AbortSignal,
): Promise<string> {
  if (entry.size > limit) throw new Error(t('webssh.editor.too_large', { name: entry.name }))
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const text: string[] = []
  let offset = 0
  let total = entry.size
  while (offset < total) {
    throwIfAborted(signal)
    const response = await downloadSftpBlock(sessionId, entry.path, offset, Math.min(total - offset, limit - offset), signal)
    const rawSize = response.headers.get('x-webssh-file-size')
    const headerSize = rawSize === null ? Number.NaN : Number(rawSize)
    if (Number.isSafeInteger(headerSize) && headerSize >= 0) total = headerSize
    if (total > limit) {
      await cancelStream(() => response.body?.cancel())
      throw new Error(t('webssh.editor.too_large', { name: entry.name }))
    }
    if (!response.body) throw new Error(t('webssh.error.generic'))
    const before = offset
    const reader = response.body.getReader()
    try {
      for (;;) {
        throwIfAborted(signal)
        const { done, value } = await reader.read()
        if (done) break
        if (offset + value.byteLength > limit) {
          await cancelStream(() => reader.cancel())
          throw new Error(t('webssh.editor.too_large', { name: entry.name }))
        }
        if (value.includes(0)) throw new Error(t('webssh.editor.binary', { name: entry.name }))
        offset += value.byteLength
        try {
          text.push(decoder.decode(value, { stream: true }))
        } catch {
          throw new Error(t('webssh.editor.binary', { name: entry.name }))
        }
      }
    } finally {
      reader.releaseLock()
    }
    if (offset === before && offset < total) throw new Error(t('webssh.error.generic'))
    if (offset > total) throw new Error(t('webssh.error.generic'))
  }
  throwIfAborted(signal)
  try {
    text.push(decoder.decode())
  } catch {
    throw new Error(t('webssh.editor.binary', { name: entry.name }))
  }
  return text.join('')
}
