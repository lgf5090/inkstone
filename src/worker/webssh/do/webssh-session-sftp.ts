
import { isValidId } from '../../lib/id'
import { SFTPClient } from '../sftp/client'
import { listDirectory, readFileRange, statEntry, writeFileChunks, SftpOperationError } from '../sftp/operations'
import { normalizeSftpPath } from '../sftp/paths'
import { WEBSSH_SFTP_MAX_FILE_BYTES, WEBSSH_SFTP_MAX_UPLOAD_PARTS } from '../sftp/limits'
import { auditPath, sftpJson, sftpJsonError, sftpErrorResponse } from './webssh-session-support'
import { WebsshSessionAuth } from './webssh-session-auth'
export abstract class WebsshSessionSftp extends WebsshSessionAuth {

  // ---- SFTP side channel (W5) ---------------------------------------------------------------

  /**
   * The SFTP REST surface reaches this object through the Worker's binding, never through a public
   * URL. Every request re-reads the session row so a closed or foreign session answers 404/409
   * before any SSH work happens.
   */
  async handleSftpRequest(request: Request, sessionId: string, userId: string): Promise<Response> {
    if (request.method !== 'POST') return sftpJsonError(405, 'method_not_allowed', 'SFTP operations are POST-only')
    const row = await this.env.DB.prepare(
      `SELECT status, host_id FROM webssh_sessions WHERE id = ?1 AND user_id = ?2`,
    )
      .bind(sessionId, userId)
      .first<{ status: string; host_id: string }>()
    if (!row) return sftpJsonError(404, 'not_found', 'That session does not exist')
    if (row.status !== 'active' || this.finalized) {
      return sftpJsonError(409, 'session_not_ready', 'The SSH session is not active')
    }
    this.sessionId = sessionId
    this.userId = userId
    this.hostId = row.host_id
    this.touch()

    let body: Record<string, unknown>
    try {
      const parsed: unknown = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body')
      body = parsed as Record<string, unknown>
    } catch {
      return sftpJsonError(400, 'bad_request', 'The SFTP operation body must be a JSON object')
    }
    try {
      return await this.runSftp(() => this.executeSftpOperation(body))
    } catch (error) {
      return sftpErrorResponse(error)
    }
  }

  runSftp<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.sftpChain.then(operation, operation)
    this.sftpChain = run.catch(() => undefined)
    return run
  }

  async executeSftpOperation(body: Record<string, unknown>): Promise<Response> {
    const op = body.op
    if (op === 'list') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      const listing = await listDirectory(client, path)
      await this.audit('file_list', {
        hostId: this.hostId,
        metadata: { path: auditPath(listing.path), count: listing.entries.length },
      })
      return sftpJson({ path: listing.path, entries: listing.entries })
    }
    if (op === 'download') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      const offset = body.offset === undefined ? 0 : Number(body.offset)
      const length = body.length === undefined ? undefined : Number(body.length)
      const range = await readFileRange(client, path, offset, length)
      await this.audit('file_download', {
        hostId: this.hostId,
        metadata: { path: auditPath(path), offset: range.offset, bytes: range.data.length },
      })
      return new Response(range.data, {
        headers: {
          'content-type': 'application/octet-stream',
          'content-length': String(range.data.length),
          'x-webssh-file-size': String(range.size),
          'x-webssh-range-offset': String(range.offset),
        },
      })
    }
    if (op === 'stat') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      const entry = await statEntry(client, path)
      return sftpJson({ entry })
    }
    if (op === 'mkdir') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      await client.mkdir(path)
      await this.audit('dir_create', { hostId: this.hostId, metadata: { path: auditPath(path) } })
      return sftpJson({ ok: true })
    }
    if (op === 'remove') {
      const client = await this.ensureSftpClient()
      const path = normalizeSftpPath(body.path)
      const kind = body.kind === 'directory' ? 'directory' : 'file'
      if (kind === 'directory') await client.rmdir(path)
      else await client.removeFile(path)
      await this.audit('file_delete', { hostId: this.hostId, metadata: { path: auditPath(path), kind } })
      return sftpJson({ ok: true })
    }
    if (op === 'rename') {
      const client = await this.ensureSftpClient()
      const from = normalizeSftpPath(body.from)
      const to = normalizeSftpPath(body.to)
      const overwrite = body.overwrite === true
      await client.rename(from, to, overwrite)
      await this.audit('file_rename', {
        hostId: this.hostId,
        metadata: { from: auditPath(from, 512), to: auditPath(to, 512), overwrite },
      })
      return sftpJson({ ok: true })
    }
    if (op === 'upload') {
      return this.executeSftpUpload(body)
    }
    return sftpJsonError(400, 'bad_request', 'Unsupported SFTP operation')
  }

  /**
   * Writes a staged upload (R2 `webssh/documents/uploads/<user>/<transfer>/parts/...`) into the
   * remote host. The Worker has already verified chunk offsets; this object re-checks size and
   * that the transfer prefix belongs to the session's owner.
   */
  async executeSftpUpload(body: Record<string, unknown>): Promise<Response> {
    const client = await this.ensureSftpClient()
    const path = normalizeSftpPath(body.path)
    const size = Number(body.size)
    if (!Number.isSafeInteger(size) || size < 0 || size > WEBSSH_SFTP_MAX_FILE_BYTES) {
      throw new SftpOperationError('file_too_large', 'The upload size is invalid or exceeds 2 GiB')
    }
    const transferId = body.transferId
    if (typeof transferId !== 'string' || !isValidId(transferId)) {
      throw new SftpOperationError('bad_request', 'Invalid upload transfer id')
    }
    const r2 = this.env.FILES
    if (!r2) throw new SftpOperationError('storage_unavailable', 'R2 staging is not bound')
    const prefix = `webssh/documents/uploads/${this.userId}/${transferId}/`
    const parts: R2Object[] = []
    let cursor: string | undefined
    do {
      const listed = await r2.list({ prefix: `${prefix}parts/`, cursor })
      parts.push(...listed.objects)
      if (parts.length > WEBSSH_SFTP_MAX_UPLOAD_PARTS) {
        throw new SftpOperationError('too_many_entries', 'The staged upload has too many parts')
      }
      cursor = listed.truncated ? listed.cursor : undefined
    } while (cursor)
    parts.sort((left, right) => left.key.localeCompare(right.key))
    if (parts.length === 0 && size > 0) throw new SftpOperationError('size_mismatch', 'The staged upload has no parts')

    async function* readParts(): AsyncGenerator<Uint8Array> {
      for (const part of parts) {
        const object = await r2!.get(part.key)
        if (!object) throw new SftpOperationError('size_mismatch', 'A staged upload part disappeared')
        const reader = object.body.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (value.length > 0) yield value
          }
        } finally {
          reader.releaseLock()
        }
      }
    }

    await writeFileChunks(client, path, size, readParts())
    await this.audit('file_upload', {
      hostId: this.hostId,
      metadata: { path: auditPath(path), bytes: size, transferId, parts: parts.length },
    })
    return sftpJson({ ok: true })
  }

  async ensureSftpClient(): Promise<SFTPClient> {
    if (this.sftpClient) return this.sftpClient
    const session = this.session
    if (!session) throw new SftpOperationError('session_not_ready', 'The SSH session is not connected')
    let client: SFTPClient | null = null
    const buffered: Uint8Array[] = []
    const channel = await session.openSubsystem('sftp', {
      onData: (data) => {
        if (!client) {
          buffered.push(data)
          return
        }
        try {
          client.feed(data)
        } catch (error) {
          this.disposeSftp(error instanceof Error ? error : new Error(String(error)))
        }
      },
      onEof: () => this.disposeSftp(new Error('The SFTP subsystem ended')),
      onClose: () => this.disposeSftp(new Error('The SFTP subsystem channel closed')),
    })
    client = new SFTPClient((packet) => channel.write(packet), { requestTimeoutMs: 30_000 })
    this.sftpClient = client
    this.sftpChannel = channel
    const initialized = client.initialize()
    for (const chunk of buffered) client.feed(chunk)
    try {
      await initialized
    } catch (error) {
      this.disposeSftp(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
    return client
  }

  disposeSftp(reason: Error): void {
    const client = this.sftpClient
    const channel = this.sftpChannel
    this.sftpClient = null
    this.sftpChannel = null
    client?.dispose(reason)
    if (channel) void channel.close().catch(() => undefined)
  }
}
