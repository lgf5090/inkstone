// W5 SFTP operations shared by the Durable Object and the route tests: directory listing,
// bounded reads and streamed writes. Limits live in `limits.ts`, path rules in `paths.ts`.

import type { WebsshSftpEntry } from '@shared/webssh/types'
import type { SFTPClient } from './client'
import type { SFTPAttrs, SFTPFileKind } from './types'
import { formatSftpPermissions, getSftpFileKind, SFTP_OPEN_FLAGS } from './types'
import {
  WEBSSH_SFTP_MAX_BLOCK_BYTES,
  WEBSSH_SFTP_MAX_DIRECTORY_ENTRIES,
  WEBSSH_SFTP_MAX_FILE_BYTES,
  WEBSSH_SFTP_PIPELINE_DEPTH,
  WEBSSH_SFTP_WIRE_CHUNK_BYTES,
} from './limits'
import { isSafeRemoteName, joinRemotePath } from './paths'

export class SftpOperationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'SftpOperationError'
  }
}

export function sftpSize(value: SFTPAttrs['size'] | undefined): number {
  if (value === undefined) return 0
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

function longnameOwner(longname: string): { owner: string; group: string } | null {
  const parts = longname.trim().split(/\s+/)
  if (parts.length < 4 || !/^[\d,]+$/.test(parts[1] ?? '')) return null
  return { owner: parts[2] ?? '', group: parts[3] ?? '' }
}

function entryFromAttrs(directory: string, name: string, longname: string, attrs: SFTPAttrs): WebsshSftpEntry {
  const names = longnameOwner(longname)
  return {
    name,
    path: joinRemotePath(directory, name),
    kind: getSftpFileKind(attrs) as SFTPFileKind,
    size: sftpSize(attrs.size),
    mtime: attrs.mtime ?? null,
    permissions: formatSftpPermissions(attrs),
    uid: attrs.uid ?? null,
    gid: attrs.gid ?? null,
    owner: names?.owner ?? (attrs.uid === undefined ? '' : String(attrs.uid)),
    group: names?.group ?? (attrs.gid === undefined ? '' : String(attrs.gid)),
    longname,
  }
}

export async function statEntry(client: SFTPClient, path: string): Promise<WebsshSftpEntry> {
  const attrs = await client.stat(path)
  const name = path.split('/').filter(Boolean).pop() ?? '/'
  const directory = path === '/' ? '/' : path.slice(0, Math.max(1, path.lastIndexOf('/')))
  return entryFromAttrs(directory, name, '', attrs)
}

/** REALPATH + OPENDIR/READDIR until EOF; `.`/`..` and unsafe names are dropped. */
export async function listDirectory(client: SFTPClient, path: string): Promise<{ path: string; entries: WebsshSftpEntry[] }> {
  const canonical = await client.realpath(path)
  const handle = await client.openDir(canonical)
  const entries: WebsshSftpEntry[] = []
  try {
    for (;;) {
      const batch = await client.readDir(handle)
      if (!batch) break
      for (const item of batch) {
        if (!isSafeRemoteName(item.filename)) continue
        entries.push(entryFromAttrs(canonical, item.filename, item.longname, item.attrs))
        if (entries.length > WEBSSH_SFTP_MAX_DIRECTORY_ENTRIES) {
          throw new SftpOperationError('too_many_entries', 'The directory has too many entries to list')
        }
      }
    }
  } finally {
    await client.closeHandle(handle).catch(() => undefined)
  }
  return { path: canonical, entries }
}

export async function statPath(client: SFTPClient, path: string): Promise<SFTPAttrs> {
  return client.stat(path)
}

export interface SftpReadRange {
  data: Uint8Array
  offset: number
  size: number
  attrs: SFTPAttrs
}

/**
 * Reads at most `length` bytes, defaulting to a full 64 MiB block. A whole file larger than the
 * 2 GiB policy cap is refused even when the caller asked for a small range.
 */
export async function readFileRange(
  client: SFTPClient,
  path: string,
  offset: number,
  length?: number,
): Promise<SftpReadRange> {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new SftpOperationError('invalid_range', 'The offset must be a non-negative integer')
  if (length !== undefined && (!Number.isSafeInteger(length) || length < 0)) {
    throw new SftpOperationError('invalid_range', 'The length must be a non-negative integer')
  }
  const attrs = await client.stat(path)
  if (getSftpFileKind(attrs) === 'directory') throw new SftpOperationError('is_directory', 'That path is a directory')
  const size = sftpSize(attrs.size)
  if (size > WEBSSH_SFTP_MAX_FILE_BYTES) throw new SftpOperationError('file_too_large', 'The remote file exceeds the 2 GiB limit')
  if (offset > size) throw new SftpOperationError('invalid_range', 'The offset is past the end of the file')

  const remainingFile = size - offset
  const requested = length === undefined ? Math.min(remainingFile, WEBSSH_SFTP_MAX_BLOCK_BYTES) : length
  if (requested > WEBSSH_SFTP_MAX_BLOCK_BYTES) throw new SftpOperationError('block_too_large', 'A read block may not exceed 64 MiB')
  const toRead = Math.min(requested, remainingFile)

  const handle = await client.openFile(path, SFTP_OPEN_FLAGS.READ)
  const output = new Uint8Array(toRead)
  let position = offset
  let remaining = toRead
  let received = 0
  try {
    while (remaining > 0) {
      const batch: Array<{ offset: number; length: number }> = []
      for (let index = 0; index < WEBSSH_SFTP_PIPELINE_DEPTH && remaining > 0; index += 1) {
        const length = Math.min(remaining, WEBSSH_SFTP_WIRE_CHUNK_BYTES)
        batch.push({ offset: position, length })
        position += length
        remaining -= length
      }
      const settled = await Promise.allSettled(batch.map((item) => client.readFile(handle, item.offset, item.length)))
      const failed = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failed) throw failed.reason
      const results = settled.map((result) => (result as PromiseFulfilledResult<Uint8Array | null>).value)
      let restartAt: number | null = null
      for (let index = 0; index < results.length; index += 1) {
        const data = results[index]
        if (!data || data.length === 0) {
          remaining = 0
          break
        }
        output.set(data, received)
        received += data.length
        if (data.length < batch[index].length) {
          restartAt = batch[index].offset + data.length
          break
        }
      }
      if (restartAt !== null) {
        position = restartAt
        remaining = toRead - received
      } else if (remaining === 0) {
        break
      }
    }
  } finally {
    await client.closeHandle(handle).catch(() => undefined)
  }
  return { data: received === output.length ? output : output.slice(0, received), offset, size, attrs }
}

export interface SftpUploadPart {
  readonly key: string
  readonly size: number
}

/** Rejects gaps, overlaps and malformed offsets before any remote file is opened. */
export function validateSftpUploadParts(parts: readonly SftpUploadPart[], prefix: string, size: number): number {
  if (!Number.isSafeInteger(size) || size < 0) throw new SftpOperationError('invalid_size', 'The upload size is invalid')
  const sorted = [...parts].sort((left, right) => left.key.localeCompare(right.key))
  let covered = 0
  for (const part of sorted) {
    const partPrefix = `${prefix}parts/`
    const suffix = part.key.slice(partPrefix.length)
    if (!part.key.startsWith(partPrefix) || !/^\d{12}$/.test(suffix)) throw new SftpOperationError('upload_incomplete', 'The staged upload has an invalid part')
    const offset = Number(suffix)
    if (!Number.isSafeInteger(offset) || offset !== covered || !Number.isSafeInteger(part.size) || part.size <= 0 || offset + part.size > size) {
      throw new SftpOperationError('upload_incomplete', 'The staged upload does not cover the declared file size')
    }
    covered += part.size
  }
  if (covered !== size) throw new SftpOperationError('upload_incomplete', 'The staged upload does not cover the declared file size')
  return covered
}

/** Writes exactly `size` bytes from an async chunk source through a bounded SFTP pipeline. */
export async function writeFileChunks(
  client: SFTPClient,
  path: string,
  size: number,
  chunks: AsyncIterable<Uint8Array>,
): Promise<void> {
  if (!Number.isSafeInteger(size) || size < 0) throw new SftpOperationError('invalid_size', 'The upload size is invalid')
  if (size > WEBSSH_SFTP_MAX_FILE_BYTES) throw new SftpOperationError('file_too_large', 'The upload exceeds the 2 GiB limit')
  if (!client.posixRenameSupported) {
    throw new SftpOperationError('atomic_overwrite_unsupported', 'The SFTP server cannot atomically replace files')
  }
  const directory = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) || '/' : '/'
  const temporaryPath = `${directory === '/' ? '' : directory}/.inkstone-upload-${crypto.randomUUID()}`
  const handle = await client.openFile(
    temporaryPath,
    SFTP_OPEN_FLAGS.WRITE | SFTP_OPEN_FLAGS.CREATE | SFTP_OPEN_FLAGS.TRUNCATE | SFTP_OPEN_FLAGS.EXCLUSIVE,
  )
  let written = 0
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await client.closeHandle(handle)
  }
  const removeTemporary = async () => {
    try {
      await client.removeFile(temporaryPath)
    } catch (error) {
      console.warn('[inkstone] Could not remove temporary SFTP upload:', error)
    }
  }
  try {
    const pending: Array<Promise<{ error?: unknown }>> = []
    const flush = async () => {
      const results = await Promise.all(pending.splice(0))
      const failed = results.find((result) => 'error' in result)
      if (failed) throw failed.error
    }
    for await (const chunk of chunks) {
      let offset = 0
      while (offset < chunk.length) {
        const block = chunk.subarray(offset, offset + WEBSSH_SFTP_WIRE_CHUNK_BYTES)
        if (written + block.length > size) throw new SftpOperationError('size_mismatch', 'The upload is larger than the declared size')
        pending.push(client.writeFile(handle, written, block).then(() => ({}), (error: unknown) => ({ error })))
        written += block.length
        offset += block.length
        if (pending.length >= WEBSSH_SFTP_PIPELINE_DEPTH) await flush()
      }
    }
    await flush()
    if (written !== size) throw new SftpOperationError('size_mismatch', 'The upload is shorter than the declared size')
    await close()
    await client.rename(temporaryPath, path, true)
  } catch (error) {
    try {
      await close()
    } catch (closeError) {
      console.warn('[inkstone] Could not close temporary SFTP upload:', closeError)
    }
    await removeTemporary()
    throw error
  }
}
