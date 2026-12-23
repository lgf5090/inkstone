/**
 * R2 storage helpers for Short Links backups and exported files.
 *
 * Path invariants:
 * - Backups: `tools/shortlinks/backup/${userId}/${backupId}.json`
 * - TXT: `tools/shortlinks/txt/${userId}/${fileId}.txt`
 * - CSV: `tools/shortlinks/csv/${userId}/${fileId}.csv`
 */

import { ApiError } from '../../lib/errors'

export function getShortlinksBackupR2Key(userId: string, backupId: string): string {
  return `tools/shortlinks/backup/${userId}/${backupId}.json`
}

export function getShortlinksExportTxtR2Key(userId: string, fileId: string): string {
  return `tools/shortlinks/txt/${userId}/${fileId}.txt`
}

export function getShortlinksExportCsvR2Key(userId: string, fileId: string): string {
  return `tools/shortlinks/csv/${userId}/${fileId}.csv`
}

export async function pruneExpiredShortlinksExports(r2: R2Bucket | undefined, userId: string, maxAgeSeconds = 86400): Promise<void> {
  if (!r2 || typeof r2.list !== 'function') return
  const cutoff = Date.now() - maxAgeSeconds * 1000
  const prefixes = [
    `tools/shortlinks/txt/${userId}/`,
    `tools/shortlinks/csv/${userId}/`,
    `tools/shortlinks/backup/${userId}/export_`,
  ]
  try {
    for (const prefix of prefixes) {
      let cursor: string | undefined
      do {
        const page = await r2.list({ prefix, cursor })
        for (const object of page.objects) {
          if (object.uploaded.getTime() < cutoff) await r2.delete(object.key)
        }
        cursor = page.truncated ? page.cursor : undefined
      } while (cursor)
    }
  } catch (err) {
    console.warn('[shortlinks] failed to prune expired export files', err instanceof Error ? err.message : String(err))
  }
}

export async function uploadShortlinksFileToR2(
  r2: R2Bucket | undefined,
  key: string,
  content: string | Uint8Array,
  contentType: string,
): Promise<{ key: string; size: number }> {
  if (!r2) {
    throw new ApiError(503, 'storage_unavailable', 'R2 storage is not configured')
  }

  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content
  await r2.put(key, bytes, {
    httpMetadata: {
      contentType,
      cacheControl: 'no-store',
    },
  })

  return { key, size: bytes.byteLength }
}
