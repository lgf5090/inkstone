/**
 * GuangYaPan driver.
 *
 * Ported from the reference implementation at `OpenList-Worker/src/backend/drivers/guangyapan`.
 * A stored access token wins; otherwise a refresh token is rotated through the account endpoint.
 * When the owner has neither token, the SMS verification handshake (`captcha init` → send code →
 * verify code → sign in) completes the login. Writes use the resource API and uploads go through
 * the instant-upload handshake followed by signed OSS requests.
 */
import { findCloudDriveDriver } from '@shared/clouddrive/drivers'
import { DriverError, asBytes, type DriverContext, type DriverEntry, type DriverListOptions, type DriverListResult, type DriverUploadOptions, type MountDriver } from './contract'
import {
  HttpDriverBase,
  collectPages,
  driverFileName,
  driverParentPath,
  driverPath,
  uploadInParts,
} from './http'
import { singleFlightRefresh } from './token'
import type { GypFile, GypToken, GypCommon, GypUploadToken, GypIdentity } from './guangyapan-support'
export * from './guangyapan-support'
import { ACCOUNT, API, PAGE_SIZE, MAX_LIST_PAGES, ORDER_BY, SORT_TYPE, UPLOAD_PART_SIZE, md5, identityOf, buildAccountHeaders, completeGuangYaPanLogin, fileEntry, downloadError, isSuccessMessage, isUploadDoneMessage, normalizeOssEndpoint, ossRequest, validName } from './guangyapan-support'

/**
 * Sends an SMS verification code and returns the `verification_id` needed to finish signing in.
 * The captcha token and the verification id are persisted so a later `completeGuangYaPanLogin`
 * call does not have to resend the code.
 */

/**
 * Verifies the SMS code, signs in and persists the access/refresh token pair. The verification id
 * comes from `ctx.credentials`, which `requestGuangYaPanVerification` just wrote.
 */

export class GuangYaPanDriver extends HttpDriverBase implements MountDriver {
  readonly definition = findCloudDriveDriver('guangyapan')!
  readonly capabilities = this.definition.capabilities
  private token: string
  private refreshTokenValue: string
  private readonly identity: GypIdentity
  private readonly pathIds = new Map<string, string>()

  constructor(ctx: DriverContext) {
    super(ctx)
    this.token = String(ctx.credentials.accessToken ?? '').trim()
    this.refreshTokenValue = String(ctx.credentials.refreshToken ?? '').trim()
    this.identity = identityOf(ctx)
  }

  protected async login(force: boolean): Promise<void> {
    if (!force && this.token) return
    const phone = this.configText('phoneNumber') || String(this.ctx.credentials.phoneNumber ?? '')
    const verifyCode = String(this.ctx.credentials.verifyCode ?? '').trim()
    if (phone && this.refreshTokenValue) {
      this.token = await this.refresh()
      return
    }
    if (phone && verifyCode && String(this.ctx.credentials.verificationId ?? '').trim()) {
      const tokens = await completeGuangYaPanLogin(this.ctx, verifyCode)
      this.token = tokens.accessToken
      this.refreshTokenValue = tokens.refreshToken || this.refreshTokenValue
      return
    }
    throw DriverError.auth(
      'GuangYaPan needs an access token or a phone number with a refresh token; request an SMS code to finish signing in.',
    )
  }

  private clientId(): string {
    return String(this.ctx.credentials.clientId ?? '')
  }

  private accountHeaders(): Record<string, string> {
    return buildAccountHeaders(this.identity)
  }

  private apiHeaders(): Record<string, string> {
    return {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      Did: this.identity.deviceId,
      Dt: '4',
      Authorization: `Bearer ${this.token}`,
    }
  }

  private async refresh(): Promise<string> {
    const beforeAccess = String(this.ctx.credentials.accessToken ?? '')
    const beforeRefresh = this.refreshTokenValue
    if (!this.clientId()) {
      throw DriverError.auth('GuangYaPan needs a client id to refresh the access token')
    }
    return await singleFlightRefresh(
      this.ctx,
      async () => {
        let payload: GypToken
        try {
          payload = await this.accountPost<GypToken>('/v1/auth/token', {
            client_id: this.clientId(),
            grant_type: 'refresh_token',
            refresh_token: beforeRefresh,
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : 'GuangYaPan rejected the refresh token'
          await this.ctx.markNeedsReauth(message)
          throw DriverError.auth(message)
        }
        if (!payload?.access_token) {
          const message = 'GuangYaPan returned no access token while refreshing'
          await this.ctx.markNeedsReauth(message)
          throw DriverError.auth(message)
        }
        const patch: Record<string, string> = {
          accessToken: payload.access_token,
          refreshToken: payload.refresh_token || beforeRefresh,
          expiresAt: String(Date.now() + (Number(payload.expires_in) || 3600) * 1000),
        }
        try {
          const effective = await this.ctx.saveCredentials(patch, {
            expect: { accessToken: beforeAccess, refreshToken: beforeRefresh },
          })
          this.token = String(effective.accessToken ?? payload.access_token)
          this.refreshTokenValue = String(effective.refreshToken ?? patch.refreshToken)
        } catch (error) {
          const message = error instanceof Error ? error.message : 'GuangYaPan could not persist the refreshed token'
          await this.ctx.markNeedsReauth(message)
          throw DriverError.auth(message)
        }
        return this.token
      },
      async () => {
        await this.ctx.reloadCredentials?.()
        const current = String(this.ctx.credentials.accessToken ?? '')
        const currentRefresh = String(this.ctx.credentials.refreshToken ?? '')
        return current && (current !== beforeAccess || currentRefresh !== beforeRefresh) ? current : null
      },
    )
  }

  private async accountPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const response = await this.request(`${ACCOUNT}${path}`, {
      method: 'POST',
      headers: this.accountHeaders(),
      body: JSON.stringify(body),
    })
    const payload = await response.json().catch(() => null) as (T & { error?: string; error_description?: string }) | null
    if (!payload) throw DriverError.upstream('GuangYaPan returned an unexpected body')
    if (payload.error) {
      throw DriverError.auth(`GuangYaPan token endpoint refused: ${payload.error_description || payload.error}`)
    }
    return payload
  }

  private async api<T>(path: string, body: Record<string, unknown>): Promise<GypCommon<T>> {
    if (!this.token) throw DriverError.auth('GuangYaPan needs an access token')
    const response = await this.request(`${API}${path}`, {
      method: 'POST',
      headers: this.apiHeaders(),
      body: JSON.stringify(body),
    })
    const payload = await response.json().catch(() => null) as GypCommon<T> | null
    if (!payload) throw DriverError.upstream('GuangYaPan returned an unexpected body')
    if (payload.error) throw DriverError.auth(`GuangYaPan refused the request: ${payload.error}`)
    const code = Number(payload.code)
    if (code === 401 || code === 403) throw DriverError.auth(`GuangYaPan refused the access token (code ${code})`)
    if (code === 404) throw DriverError.notFound(`GuangYaPan could not find the resource (code ${code})`)
    if (code === 429) throw DriverError.rateLimited('GuangYaPan is rate limiting requests')
    return payload
  }

  private effectivePath(clean: string): string {
    const prefix = this.configText('rootPath').trim()
    if (!prefix) return clean
    const normalized = driverPath(prefix)
    if (normalized === '/') return clean
    return clean === '/' ? normalized : `${normalized}${clean}`
  }

  private rootId(): string {
    return ''
  }

  private async fileList(parentId: string, page: number, pageSize: number): Promise<{ items: GypFile[]; next: string | null }> {
    const payload = await this.api<{ total?: number; list?: GypFile[] }>('/userres/v1/file/get_file_list', {
      parentId,
      page: page - 1,
      pageSize,
      orderBy: ORDER_BY,
      sortType: SORT_TYPE,
    })
    const items = payload.data?.list ?? []
    const total = Number(payload.data?.total)
    const more = items.length >= pageSize
      || (Number.isFinite(total) && total > 0 && page * pageSize < total)
    return { items, next: more ? String(page + 1) : null }
  }

  private async allFiles(parentId: string): Promise<GypFile[]> {
    const collected = await collectPages(
      async ({ page }) => await this.fileList(parentId, page, PAGE_SIZE),
      { maxPages: MAX_LIST_PAGES },
    )
    return collected.items
  }

  private async resolveFolderId(clean: string): Promise<string> {
    if (clean === '/') return this.rootId()
    const cached = this.pathIds.get(clean)
    if (cached) return cached

    const segments = clean.slice(1).split('/')
    let current = this.rootId()
    let prefix = ''
    for (const segment of segments) {
      const files = await this.allFiles(current)
      const found = files.find((file) => file.resType === 2 && file.fileName === segment)
      if (!found) throw DriverError.notFound(`GuangYaPan could not find ${segment}`)
      current = found.fileId
      prefix = `${prefix}/${segment}`
      this.pathIds.set(prefix, current)
    }
    return current
  }

  private async resolveItem(clean: string): Promise<GypFile> {
    if (clean === '/') throw DriverError.notFound('The root is not a file')
    const parentId = await this.resolveFolderId(driverParentPath(clean))
    const name = driverFileName(clean)
    const files = await this.allFiles(parentId)
    const found = files.find((file) => file.fileName === name)
    if (!found) throw DriverError.notFound(`GuangYaPan could not find ${name}`)
    return found
  }

  private async downloadUrl(fileId: string): Promise<string> {
    const payload = await this.api<{ signedURL?: string; downloadUrl?: string }>(
      '/nd.bizuserres.s/v1/get_res_download_url',
      { fileId },
    )
    const url = (payload.data?.signedURL || payload.data?.downloadUrl || '').trim()
    if (!url) throw DriverError.notFound('GuangYaPan returned no download address')
    return url
  }

  async list(path: string, options: DriverListOptions = {}): Promise<DriverListResult> {
    const clean = driverPath(path)
    return await this.withAuth(async () => {
      const folderId = await this.resolveFolderId(this.effectivePath(clean))
      const pageSize = Math.min(PAGE_SIZE, Math.max(1, options.pageSize ?? PAGE_SIZE))
      const filter = (entries: DriverEntry[]): DriverEntry[] => {
        if (!options.search) return entries
        const needle = options.search.toLowerCase()
        return entries.filter((entry) => entry.name.toLowerCase().includes(needle))
      }
      if (options.page !== undefined) {
        const page = await this.fileList(folderId, Math.max(1, options.page), pageSize)
        return {
          entries: filter(page.items.map(fileEntry)),
          cursor: page.next,
          truncated: page.next !== null,
        }
      }
      const collected = await collectPages(
        async ({ page }) => await this.fileList(folderId, page, pageSize),
        { maxPages: MAX_LIST_PAGES },
      )
      return { entries: filter(collected.items.map(fileEntry)), cursor: null, truncated: collected.truncated }
    })
  }

  async stat(path: string): Promise<DriverEntry> {
    const clean = driverPath(path)
    return await this.withAuth(async () => {
      const effective = this.effectivePath(clean)
      if (effective === '/') {
        return { name: 'root', kind: 'folder', size: 0, modifiedAt: Date.now(), ref: this.rootId() }
      }
      return fileEntry(await this.resolveItem(effective))
    })
  }

  async read(path: string, range?: string | null): Promise<Response> {
    const clean = driverPath(path)
    return await this.withAuth(async () => {
      const file = await this.resolveItem(this.effectivePath(clean))
      if (file.resType === 2) throw DriverError.unsupported('A folder cannot be read as a file')
      const url = await this.downloadUrl(file.fileId)
      const response = await fetch(url, {
        headers: { ...(range ? { Range: range } : {}) },
        redirect: 'follow',
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => undefined)
        throw downloadError(response.status)
      }
      return response
    })
  }

  async directLink(path: string): Promise<string | null> {
    const clean = driverPath(path)
    return await this.withAuth(async () => {
      const file = await this.resolveItem(this.effectivePath(clean))
      if (file.resType === 2) return null
      try {
        return await this.downloadUrl(file.fileId)
      } catch (error) {
        if (error instanceof DriverError && error.kind === 'not_found') return null
        throw error
      }
    })
  }

  private async waitTask(taskId: string): Promise<void> {
    for (let attempt = 0; attempt < 30; attempt++) {
      const payload = await this.api<{ status?: number }>('/nd.bizuserres.s/v1/get_task_status', { taskId })
      if (!isSuccessMessage(String(payload.msg ?? ''))) {
        throw DriverError.upstream(`GuangYaPan task ${taskId} failed: ${payload.msg || 'unknown error'}`)
      }
      const status = Number(payload.data?.status)
      if (status === 2) return
      if (status === -1 || status === 3) throw DriverError.upstream(`GuangYaPan task ${taskId} failed with status ${status}`)
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    throw DriverError.upstream(`GuangYaPan task ${taskId} timed out`)
  }

  private async waitUploadTask(taskId: string): Promise<void> {
    for (let attempt = 0; attempt < 30; attempt++) {
      const payload = await this.api<{ fileId?: string }>('/nd.bizuserres.s/v1/file/get_info_by_task_id', { taskId })
      if (payload.data?.fileId) return
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    throw DriverError.upstream(`GuangYaPan upload task ${taskId} timed out`)
  }

  private async signedOssRequest(input: {
    method: 'POST' | 'PUT'
    url: string
    resource: string
    contentType: string
    body?: BodyInit
    creds: { accessKeyID: string; secretAccessKey: string; sessionToken: string }
  }): Promise<Response> {
    return await ossRequest({
      method: input.method,
      url: input.url,
      contentType: input.contentType,
      body: input.body,
      resource: input.resource,
      securityToken: input.creds.sessionToken,
      accessKeyID: input.creds.accessKeyID,
      secretAccessKey: input.creds.secretAccessKey,
    })
  }

  async upload(path: string, body: Uint8Array | ReadableStream, options: DriverUploadOptions): Promise<void> {
    const clean = driverPath(path)
    const bytes = await asBytes(body)
    if (bytes.byteLength !== options.size) throw DriverError.invalid('The upload body does not match the declared size')
    const effective = this.effectivePath(clean)
    const name = validName(driverFileName(effective))
    return await this.withAuth(async () => {
      const parentId = await this.resolveFolderId(driverParentPath(effective))
      const payload = await this.api<GypUploadToken>('/nd.bizuserres.s/v1/get_res_center_token', {
        capacity: 2,
        name,
        parentId,
        res: { fileSize: bytes.byteLength, md5: md5(bytes) },
      })
      const message = String(payload.msg ?? '')
      const alreadyDone = Number(payload.code) === 156 || isUploadDoneMessage(message)
      if (!isSuccessMessage(message) && !alreadyDone) {
        throw DriverError.upstream(`GuangYaPan rejected the upload: ${message || 'unknown error'}`)
      }
      const token = payload.data ?? {}
      const taskId = String(token.taskId ?? '')
      if (alreadyDone) {
        if (!taskId) throw DriverError.upstream('GuangYaPan reported an instant upload without a task id')
        await this.waitUploadTask(taskId)
        options.onProgress?.(bytes.byteLength, bytes.byteLength)
        return
      }

      const creds = token.creds ?? {}
      const accessKeyID = String(creds.accessKeyID || token.accessKeyID || '')
      const secretAccessKey = String(creds.secretAccessKey || token.secretAccessKey || '')
      const sessionToken = String(creds.sessionToken || token.sessionToken || '')
      if (!token.objectPath || !token.bucketName || !token.endPoint || !accessKeyID || !secretAccessKey) {
        throw DriverError.upstream('GuangYaPan returned an incomplete upload token')
      }
      const endpoint = normalizeOssEndpoint(token.endPoint, token.bucketName)
      const objectPath = token.objectPath.replace(/^\/+/, '')
      const baseUrl = `https://${token.bucketName}.${new URL(endpoint).host}/${objectPath}`
      const resource = `/${token.bucketName}/${objectPath}`
      const ossCreds = { accessKeyID, secretAccessKey, sessionToken }

      if (bytes.byteLength <= UPLOAD_PART_SIZE) {
        const response = await this.signedOssRequest({
          method: 'PUT',
          url: baseUrl,
          resource,
          contentType: 'application/octet-stream',
          body: bytes,
          creds: ossCreds,
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined)
          throw DriverError.upstream(`GuangYaPan OSS upload failed (HTTP ${response.status})`)
        }
        await response.body?.cancel().catch(() => undefined)
        options.onProgress?.(bytes.byteLength, bytes.byteLength)
      } else {
        const initiate = await this.signedOssRequest({
          method: 'POST',
          url: `${baseUrl}?uploads`,
          resource: `${resource}?uploads`,
          contentType: 'application/octet-stream',
          body: '',
          creds: ossCreds,
        })
        const initBody = await initiate.text().catch(() => '')
        if (!initiate.ok) throw DriverError.upstream(`GuangYaPan could not start a multipart upload (HTTP ${initiate.status})`)
        const uploadId = /<UploadId>([^<]+)</.exec(initBody)?.[1] ?? ''
        if (!uploadId) throw DriverError.upstream('GuangYaPan returned no multipart upload id')

        const etags = new Map<number, string>()
        const partCount = Math.ceil(bytes.byteLength / UPLOAD_PART_SIZE)
        await uploadInParts({
          size: bytes.byteLength,
          partSize: UPLOAD_PART_SIZE,
          concurrency: 1,
          uploadPart: async (partNumber, start, end) => {
            const partBody = bytes.subarray(start, end)
            const suffix = `?partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}`
            let lastError = ''
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                const response = await this.signedOssRequest({
                  method: 'PUT',
                  url: `${baseUrl}${suffix}`,
                  resource: `${resource}${suffix}`,
                  contentType: 'application/octet-stream',
                  body: partBody,
                  creds: ossCreds,
                })
                if (response.ok) {
                  const etag = response.headers.get('etag') ?? ''
                  await response.body?.cancel().catch(() => undefined)
                  if (!etag) throw DriverError.upstream('GuangYaPan returned no part ETag')
                  etags.set(partNumber, etag)
                  options.onProgress?.(end, bytes.byteLength)
                  return
                }
                lastError = `HTTP ${response.status}`
                await response.body?.cancel().catch(() => undefined)
              } catch (error) {
                lastError = error instanceof Error ? error.message : String(error)
              }
            }
            throw DriverError.upstream(`GuangYaPan OSS part ${partNumber}/${partCount} failed after one retry: ${lastError}`)
          },
          complete: async () => {
            const parts = [...etags.entries()]
              .sort(([a], [b]) => a - b)
              .map(([partNumber, etag]) => `<Part><PartNumber>${partNumber}</PartNumber><ETag>${etag}</ETag></Part>`)
              .join('')
            const suffix = `?uploadId=${encodeURIComponent(uploadId)}`
            const xml = `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUpload>${parts}</CompleteMultipartUpload>`
            const response = await this.signedOssRequest({
              method: 'POST',
              url: `${baseUrl}${suffix}`,
              resource: `${resource}${suffix}`,
              contentType: 'application/xml',
              body: xml,
              creds: ossCreds,
            })
            if (!response.ok) {
              await response.body?.cancel().catch(() => undefined)
              throw DriverError.upstream(`GuangYaPan could not complete the multipart upload (HTTP ${response.status})`)
            }
            await response.body?.cancel().catch(() => undefined)
          },
        })
      }

      if (taskId) await this.waitUploadTask(taskId)
    })
  }

  async mkdir(path: string): Promise<void> {
    const clean = driverPath(path)
    const effective = this.effectivePath(clean)
    if (effective === '/') return
    const name = validName(driverFileName(effective))
    return await this.withAuth(async () => {
      const parentId = await this.resolveFolderId(driverParentPath(effective))
      await this.api('/nd.bizuserres.s/v1/file/create_dir', { parentId, dirName: name })
      this.pathIds.clear()
    })
  }

  private async renameItem(fileId: string, newName: string): Promise<void> {
    await this.api('/nd.bizuserres.s/v1/file/rename', { fileId, newName })
    this.pathIds.clear()
  }

  async rename(path: string, newName: string): Promise<void> {
    const clean = driverPath(path)
    const targetName = validName(newName)
    return await this.withAuth(async () => {
      const item = await this.resolveItem(this.effectivePath(clean))
      await this.renameItem(item.fileId, targetName)
    })
  }

  async move(fromPath: string, toPath: string): Promise<void> {
    const from = driverPath(fromPath)
    const to = this.effectivePath(driverPath(toPath))
    const targetName = validName(driverFileName(to))
    return await this.withAuth(async () => {
      const item = await this.resolveItem(this.effectivePath(from))
      if (item.fileName !== targetName) await this.renameItem(item.fileId, targetName)
      const parentId = await this.resolveFolderId(driverParentPath(to))
      const payload = await this.api<{ taskId?: string }>('/nd.bizuserres.s/v1/file/move_file', {
        fileIds: [item.fileId],
        parentId,
      })
      const taskId = String(payload.data?.taskId ?? '')
      if (taskId) await this.waitTask(taskId)
      this.pathIds.clear()
    })
  }

  async copy(fromPath: string, toPath: string): Promise<void> {
    const from = driverPath(fromPath)
    const to = this.effectivePath(driverPath(toPath))
    return await this.withAuth(async () => {
      const item = await this.resolveItem(this.effectivePath(from))
      const parentId = await this.resolveFolderId(driverParentPath(to))
      const payload = await this.api<{ taskId?: string }>('/nd.bizuserres.s/v1/file/copy_file', {
        fileIds: [item.fileId],
        parentId,
      })
      const taskId = String(payload.data?.taskId ?? '')
      if (taskId) await this.waitTask(taskId)
      this.pathIds.clear()
    })
  }

  async remove(path: string): Promise<void> {
    const clean = driverPath(path)
    return await this.withAuth(async () => {
      const item = await this.resolveItem(this.effectivePath(clean))
      const payload = await this.api<{ taskId?: string }>('/nd.bizuserres.s/v1/file/delete_file', {
        fileIds: [item.fileId],
      })
      const taskId = String(payload.data?.taskId ?? '')
      if (taskId) await this.waitTask(taskId)
      this.pathIds.clear()
    })
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      await this.authenticate(false)
      await this.fileList(this.rootId(), 1, 1)
      return { ok: true, message: 'GuangYaPan is reachable' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'GuangYaPan is unavailable' }
    }
  }
}

export function createGuangyapanDriver(ctx: DriverContext): MountDriver {
  return new GuangYaPanDriver(ctx)
}
