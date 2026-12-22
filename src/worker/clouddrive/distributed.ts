import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { knownLengthByteStream, readBoundedBytes } from '../lib/body-stream'
import { resolveMount, type CloudDriveMountInfo } from './lib'
import { DriverError } from './drivers/contract'
import { deleteExternalObject, readExternalObject, writeExternalObject } from './external'

export interface PartMount {
  id: string
  storageId: string
  storageType: string
  weight: number
  usedBytes?: number
  capacityBytes?: number | null
  uploadPrefix?: string
}

export interface PartAssignment {
  partNumber: number
  mountId: string
  storageKey: string
}

export interface FilePartRow {
  part_number: number
  mount_id: string
  storage_key: string
  size: number
  etag: string | null
}

export async function partMounts(db: D1Database, userId: string, partSize = 0): Promise<PartMount[]> {
  const { results } = await db.prepare(
    `SELECT m.id, m.storage_id, m.weight, s.type AS storage_type, s.config, s.default_path,
            COALESCE((SELECT SUM(p.size) FROM CloudDrive_file_parts p
                       WHERE p.user_id = m.user_id AND p.mount_id = m.id), 0)
            + COALESCE((SELECT SUM(u.size) FROM CloudDrive_upload_part_objects u
                          JOIN CloudDrive_upload_sessions us ON us.id = u.session_id
                         WHERE us.user_id = m.user_id AND u.mount_id = m.id), 0) AS used_bytes
       FROM CloudDrive_mounts m
       LEFT JOIN CloudDrive_storages s ON s.user_id = m.user_id AND s.id = m.storage_id
      WHERE m.user_id = ? AND m.enabled = 1 AND m.read_only = 0
        AND (m.id = 'primary' OR (s.type = 's3' AND s.status = 'enabled'))
      ORDER BY m.sort_order, m.created_at, m.id`,
  ).bind(userId).all<{
    id: string
    storage_id: string
    weight: number
    storage_type: string | null
    config: string | null
    default_path: string | null
    used_bytes: number
  }>()
  const mounts: PartMount[] = []
  for (const row of results ?? []) {
    const config = row.config ? safeObject(row.config) : {}
    const capacity = typeof config.capacityBytes === 'number' && config.capacityBytes > 0 ? config.capacityBytes : null
    const usedBytes = Number(row.used_bytes) || 0
    if (capacity !== null && usedBytes + partSize > capacity) continue
    mounts.push({
      id: row.id,
      storageId: row.storage_id,
      storageType: row.storage_id === 'primary' ? 'r2' : row.storage_type ?? 'unknown',
      weight: row.weight,
      usedBytes,
      capacityBytes: capacity,
      uploadPrefix: row.default_path ? row.default_path.replace(/^\/+|\/+$/g, '') : '',
    })
  }
  return mounts
}

function safeObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

export function assignParts(
  sessionId: string,
  totalParts: number,
  mounts: readonly PartMount[],
  partSize = 0,
  fileSize = 0,
): PartAssignment[] {
  if (mounts.length === 0) return []
  const pool = mounts.flatMap((mount) => Array<PartMount>(Math.max(1, Math.min(10, mount.weight))).fill(mount))
  const remaining = new Map<string, number>()
  for (const mount of mounts) {
    remaining.set(mount.id, mount.capacityBytes == null
      ? Number.POSITIVE_INFINITY
      : Math.max(0, mount.capacityBytes - (mount.usedBytes ?? 0)))
  }
  const assignments: PartAssignment[] = []
  let cursor = 0
  for (let index = 0; index < totalParts; index++) {
    const bytes = partSize > 0 ? Math.min(partSize, Math.max(0, fileSize - index * partSize)) : 0
    let picked: PartMount | null = null
    for (let attempt = 0; attempt < pool.length; attempt++) {
      const candidate = pool[cursor % pool.length]!
      cursor++
      if ((remaining.get(candidate.id) ?? 0) >= bytes) {
        picked = candidate
        break
      }
    }
    if (!picked) throw new ApiError(403, 'clouddrive_quota_exceeded', 'The storage capacity limit would be exceeded')
    remaining.set(picked.id, (remaining.get(picked.id) ?? Number.POSITIVE_INFINITY) - bytes)
    assignments.push({
      partNumber: index + 1,
      mountId: picked.id,
      storageKey: picked.uploadPrefix
        ? `${picked.uploadPrefix}/CloudDrive/parts/${sessionId}/${index + 1}`
        : `CloudDrive/parts/${sessionId}/${index + 1}`,
    })
  }
  return assignments
}

async function mountFor(db: D1Database, userId: string, mountId: string): Promise<CloudDriveMountInfo> {
  return await resolveMount(db, userId, mountId)
}

export async function writePartObject(
  env: Env,
  db: D1Database,
  userId: string,
  mountId: string,
  key: string,
  body: Uint8Array | ReadableStream,
  contentType: string,
  expectedSize: number,
): Promise<string | null> {
  const limits = {
    maxBytes: expectedSize,
    expectedBytes: expectedSize,
    tooLarge: () => DriverError.invalid('The upload part is larger than its declared size'),
    mismatched: () => DriverError.invalid('The upload part does not match its declared size'),
  }
  if (mountId === 'primary') {
    if (!env.FILES) throw new ApiError(503, 'clouddrive_mount_unavailable', 'Object storage is not bound')
    const { stream, completed } = knownLengthByteStream(body, limits, expectedSize)
    const object = (await Promise.all([
      env.FILES.put(key, stream, { httpMetadata: { contentType } }),
      completed,
    ]))[0]!
    return object.etag ?? null
  }
  const bytes = await readBoundedBytes(body, limits)
  const mount = await mountFor(db, userId, mountId)
  return await writeExternalObject(env, db, mount, key, bytes, contentType)
}

async function readPartObject(
  env: Env,
  db: D1Database,
  userId: string,
  mountId: string,
  key: string,
  range: string | null,
  signal?: AbortSignal,
): Promise<Response | null> {
  if (mountId === 'primary') {
    if (!env.FILES) throw new ApiError(503, 'clouddrive_mount_unavailable', 'Object storage is not bound')
    const object = await env.FILES.get(key, range ? { range: headerRange(range) } : undefined)
    if (!object) return null
    return new Response(object.body, {
      headers: { 'Content-Length': String(object.size), 'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream' },
    })
  }
  const mount = await mountFor(db, userId, mountId)
  return await readExternalObject(env, db, mount, key, range, signal)
}

function headerRange(value: string): { offset: number; length: number } | undefined {
  const match = /^bytes=(\d+)-(\d+)$/.exec(value)
  if (!match) return undefined
  const offset = Number(match[1])
  const end = Number(match[2])
  return { offset, length: end - offset + 1 }
}

export async function fileParts(db: D1Database, userId: string, fileId: string): Promise<FilePartRow[]> {
  const { results } = await db.prepare(
    `SELECT part_number, mount_id, storage_key, size, etag FROM CloudDrive_file_parts
      WHERE user_id = ? AND file_id = ? ORDER BY part_number`,
  ).bind(userId, fileId).all<FilePartRow>()
  return results ?? []
}

export async function distributedStream(
  env: Env,
  db: D1Database,
  userId: string,
  parts: readonly FilePartRow[],
  start = 0,
  length = Infinity,
): Promise<ReadableStream> {
  let partIndex = 0
  let offset = 0
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let cancelled = false
  const abort = new AbortController()
  const end = start + length
  const nextReader = async (): Promise<ReadableStreamDefaultReader<Uint8Array> | null> => {
    while (partIndex < parts.length) {
      const part = parts[partIndex++]!
      const partStart = offset
      const partEnd = offset + part.size
      offset = partEnd
      if (partEnd <= start || partStart >= end) continue
      const from = Math.max(start, partStart) - partStart
      const to = Math.min(end, partEnd) - partStart - 1
      const range = from === 0 && to === part.size - 1 ? null : `bytes=${from}-${to}`
      const response = await readPartObject(env, db, userId, part.mount_id, part.storage_key, range, abort.signal)
      if (!response?.body) throw new Error(`Distributed part ${part.part_number} is missing`)
      return response.body.getReader()
    }
    return null
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          if (!reader) {
            reader = await nextReader()
            if (!reader) {
              controller.close()
              return
            }
          }
          const current = reader
          const { done, value } = await current.read()
          if (done) {
            reader = null
            continue
          }
          if (value) controller.enqueue(value)
          return
        }
      } catch (error) {
        reader = null
        if (cancelled) return
        abort.abort()
        controller.error(error)
      }
    },
    async cancel() {
      cancelled = true
      abort.abort()
      const current = reader
      reader = null
      if (current) await current.cancel()
    },
  }, { highWaterMark: 2 })
}

export async function deletePartObject(
  env: Env,
  db: D1Database,
  userId: string,
  mountId: string,
  key: string,
): Promise<void> {
  if (mountId === 'primary') {
    if (env.FILES) await env.FILES.delete(key)
    return
  }
  const mount = await mountFor(db, userId, mountId)
  await deleteExternalObject(env, db, mount, key)
}

export async function deleteFileParts(
  db: D1Database,
  env: Env,
  userId: string,
  fileIds: readonly string[],
): Promise<number> {
  let failed = 0
  for (let offset = 0; offset < fileIds.length; offset += 90) {
    const chunk = fileIds.slice(offset, offset + 90)
    const placeholders = chunk.map(() => '?').join(', ')
    const { results } = await db.prepare(
      `SELECT part_number, mount_id, storage_key, size, etag FROM CloudDrive_file_parts
        WHERE user_id = ? AND file_id IN (${placeholders})`,
    ).bind(userId, ...chunk).all<FilePartRow>()
    if ((results ?? []).length === 0) continue
    await db.prepare(
      `DELETE FROM CloudDrive_file_parts WHERE user_id = ? AND file_id IN (${placeholders})`,
    ).bind(userId, ...chunk).run()
    for (const part of results ?? []) {
      try {
        await deletePartObject(env, db, userId, part.mount_id, part.storage_key)
      } catch (error) {
        console.warn('[clouddrive] deleting a distributed part failed:', part.storage_key, error)
        failed += 1
      }
    }
  }
  return failed
}

export async function deleteUploadPartObjects(
  env: Env,
  db: D1Database,
  userId: string,
  sessionId: string,
): Promise<number> {
  const { results } = await db.prepare(
    `SELECT mount_id, storage_key FROM CloudDrive_upload_part_objects
      WHERE session_id = ? AND uploaded_at IS NOT NULL`,
  ).bind(sessionId).all<{ mount_id: string; storage_key: string }>()
  let failed = 0
  for (const part of results ?? []) {
    try {
      await deletePartObject(env, db, userId, part.mount_id, part.storage_key)
    } catch (error) {
      console.warn('[clouddrive] deleting an unfinished distributed part failed:', part.storage_key, error)
      failed += 1
    }
  }
  await db.prepare(`DELETE FROM CloudDrive_upload_part_objects WHERE session_id = ?`).bind(sessionId).run()
  return failed
}
