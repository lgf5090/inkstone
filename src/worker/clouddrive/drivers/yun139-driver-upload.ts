/** File upload and connectivity test methods. */
import { sha256 } from '@noble/hashes/sha2.js'
import { DriverError, asBytes, type DriverUploadOptions } from './contract'
import { cookieHeader, mergeResponseCookies, parseCookies } from './cookies'
import { driverFileName, driverParentPath, driverPath, uploadInParts } from './http'
import { USER_AGENT, MAIL_LOGIN_URL, MAIL_ARTIFACT_URL, MAIL_SSO_URL, MAIL_KEY_1, MAIL_KEY_2, utf8, bytesToHex, bytesToBase64, sha1Hex, aesCbcEncryptBase64, aesEcbDecryptHex, sortedJson, randomString } from './yun139-driver-support'
import { Yun139DriverMutations } from './yun139-driver-mutations'
export abstract class Yun139DriverUpload extends Yun139DriverMutations {

  // ---- Upload -----------------------------------------------------------------------------

  partSize(): number {
    const configured = Number(this.configText('uploadPartSize'))
    return Number.isFinite(configured) && configured > 0 ? configured : 100 * 1024 * 1024
  }

  async upload(path: string, body: Uint8Array | ReadableStream, options: DriverUploadOptions): Promise<void> {
    const clean = driverPath(path)
    const bytes = await asBytes(body)
    if (bytes.byteLength !== options.size) throw DriverError.invalid('The upload body does not match the declared size')
    await this.run(async () => {
      const name = driverFileName(clean)
      const parentId = await this.resolveFolderId(driverParentPath(clean), true)
      if (this.type() === 'personal') {
        await this.uploadLegacy(name, parentId, bytes, options)
      } else {
        await this.uploadPersonal(name, parentId, bytes, options)
      }
      this.pathIds.clear()
    })
  }

  /** personal_new plus the group/family `/dynamic/file` upload API. */
  async uploadPersonal(
    name: string,
    parentId: string,
    bytes: Uint8Array,
    options: DriverUploadOptions,
  ): Promise<void> {
    const size = bytes.byteLength
    const partSize = this.partSize()
    const partCount = Math.max(1, Math.ceil(size / partSize))
    const hash = bytesToHex(sha256(bytes))
    const common = this.commonAccount()
    const group = this.type() === 'family' || this.type() === 'group'
    const createPath = group ? '/dynamic/file/create' : '/file/create'
    const uploadUrlPath = group ? '/dynamic/file/getUploadUrl' : '/file/getUploadUrl'
    const completePath = group ? '/dynamic/file/complete' : '/file/complete'

    const buildParts = (from: number, to: number): Array<Record<string, number>> => {
      const parts: Array<Record<string, number>> = []
      for (let index = from; index < to; index += 1) {
        const start = index * partSize
        parts.push({ partNumber: index + 1, partSize: Math.min(partSize, size - start), partOffset: start })
      }
      return parts
    }

    const extras = group
      ? {
          groupId: this.cloudId(),
          groupType: this.type() === 'group' ? 2 : 1,
          catalogType: 3,
          seqNo: randomString(32),
        }
      : {}

    const created = await this.api(createPath, {
      contentHash: hash,
      contentHashAlgorithm: 'SHA256',
      contentType: options.contentType ?? 'application/octet-stream',
      parallelUpload: false,
      partInfos: buildParts(0, Math.min(partCount, 100)),
      size,
      parentFileId: parentId,
      name,
      type: 'file',
      fileRenameMode: 'auto_rename',
      ...extras,
    })
    const data = created.data as {
      exist?: boolean
      fileId?: string
      uploadId?: string
      fileName?: string
      partInfos?: Array<{ partNumber?: number; uploadUrl?: string }>
    } | undefined
    if (data?.exist) {
      options.onProgress?.(size, size)
      return
    }

    const urls = new Map<number, string>()
    for (const part of data?.partInfos ?? []) {
      if (part.partNumber && part.uploadUrl) urls.set(part.partNumber, part.uploadUrl)
    }
    for (let index = 100; index < partCount; index += 100) {
      const more = await this.api(uploadUrlPath, {
        fileId: data?.fileId,
        uploadId: data?.uploadId,
        partInfos: buildParts(index, Math.min(index + 100, partCount)),
        commonAccountInfo: common,
        ...(group ? { groupId: this.cloudId() } : {}),
      })
      const partInfos = (more.data as { partInfos?: Array<{ partNumber?: number; uploadUrl?: string }> } | undefined)?.partInfos ?? []
      for (const part of partInfos) {
        if (part.partNumber && part.uploadUrl) urls.set(part.partNumber, part.uploadUrl)
      }
    }

    if (urls.size === 0) {
      options.onProgress?.(size, size)
      return
    }

    await uploadInParts({
      size,
      partSize,
      concurrency: Math.min(8, partCount),
      uploadPart: async (partNumber, start, end) => {
        const url = urls.get(partNumber)
        if (!url) throw DriverError.upstream(`139 returned no upload URL for part ${partNumber}`)
        const response = await fetch(url, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(end - start),
            Origin: 'https://yun.139.com',
            Referer: 'https://yun.139.com/',
          },
          body: bytes.subarray(start, end),
          signal: AbortSignal.timeout(60_000),
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined)
          throw DriverError.upstream(`139 upload part ${partNumber}/${partCount} failed (HTTP ${response.status})`)
        }
        options.onProgress?.(end, size)
      },
      complete: async () => {
        await this.api(completePath, {
          contentHash: hash,
          contentHashAlgorithm: 'SHA256',
          fileId: data?.fileId,
          uploadId: data?.uploadId,
          ...(group ? { groupId: this.cloudId() } : {}),
        })
      },
    })
  }

  async uploadLegacy(
    name: string,
    parentId: string,
    bytes: Uint8Array,
    options: DriverUploadOptions,
  ): Promise<void> {
    const size = bytes.byteLength
    const created = await this.api('/orchestration/personalCloud/uploadAndDownload/v1.0/pcUploadFileRequest', {
      manualRename: 2,
      operation: 0,
      fileCount: 1,
      totalSize: 0,
      uploadContentList: [{ contentName: name, contentSize: 0 }],
      parentCatalogID: parentId,
      newCatalogName: '',
      commonAccountInfo: this.commonAccount(),
    })
    const data = created.data as {
      result?: { resultCode?: string; resultDesc?: string }
      uploadResult?: { redirectionURL?: string; uploadTaskID?: string }
    } | undefined
    if (data?.result?.resultCode !== '0') {
      throw DriverError.upstream(data?.result?.resultDesc || '139 upload request failed')
    }
    const redirection = data?.uploadResult?.redirectionURL ?? ''
    const taskId = data?.uploadResult?.uploadTaskID ?? ''
    if (!redirection) throw DriverError.upstream('139 returned no upload redirection URL')
    const partSize = this.partSize()
    await uploadInParts({
      size,
      partSize,
      concurrency: Math.min(8, Math.max(1, Math.ceil(size / partSize))),
      uploadPart: async (partNumber, start, end) => {
        const response = await fetch(redirection, {
          method: 'POST',
          headers: {
            'Content-Type': `text/plain;name=${encodeURIComponent(name)}`,
            contentSize: String(size),
            range: `bytes=${start}-${end - 1}`,
            uploadtaskID: taskId,
            rangeType: '0',
          },
          body: bytes.subarray(start, end),
          signal: AbortSignal.timeout(60_000),
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined)
          throw DriverError.upstream(`139 legacy upload part ${partNumber} failed (HTTP ${response.status})`)
        }
        options.onProgress?.(end, size)
      },
      complete: async () => undefined,
    })
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      await this.authenticate(false)
      const items = await this.listFolderItems(this.rootId())
      return { ok: true, message: `139 Cloud is reachable (${items.length} items at the root)` }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '139 Cloud is unavailable' }
    }
  }

  // ---- Mail/password sign-in ----------------------------------------------------------------

  /** 139 Mail password sign-in; the result is the `pc:<account>:<token>` Authorization value. */
  async passwordLogin(): Promise<string> {
    let mailCookies = this.mailCookies()
    const username = this.username()
    const password = this.password()
    const cguid = String(Date.now())

    const loginResponse = await fetch(MAIL_LOGIN_URL, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9',
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://mail.10086.cn',
        referer: `https://mail.10086.cn/default.html?&s=1&v=0&u=${encodeURIComponent(username)}&m=1&ec=S001&resource=indexLogin&clientid=1003&auto=on&cguid=${cguid}&mtime=45`,
        'user-agent': USER_AGENT,
        ...(mailCookies ? { Cookie: mailCookies } : {}),
      },
      body: new URLSearchParams({
        UserName: username,
        passOld: '',
        auto: 'on',
        Password: sha1Hex(`fetion.com.cn:${password}`),
        webIndexPagePwdLogin: '1',
        pwdType: '1',
        clientId: '1003',
        authType: '2',
      }),
      signal: AbortSignal.timeout(30_000),
    })
    mailCookies = cookieHeader(mergeResponseCookies(parseCookies(mailCookies), loginResponse))

    const location = loginResponse.headers.get('location') ?? ''
    let riskCode = ''
    if (location) {
      try {
        riskCode = new URL(location, MAIL_LOGIN_URL).searchParams.get('ec') ?? ''
      } catch {
        riskCode = ''
      }
    }
    if (riskCode) {
      throw DriverError.auth(
        `139 Mail risk control triggered (${riskCode}). Complete the slider/SMS challenge in a browser and ` +
          'paste the Authorization/Cookie from https://yun.139.com.',
      )
    }

    let sid = ''
    if (location) {
      try {
        sid = new URL(location, MAIL_LOGIN_URL).searchParams.get('sid') ?? ''
      } catch {
        sid = ''
      }
    }
    if (!sid) {
      const jar = parseCookies(mailCookies)
      sid = jar.Os_SSo_Sid ?? jar.sid ?? ''
    }
    if (!sid) throw DriverError.auth('139 Mail sign-in did not return a session id; paste a browser Authorization instead.')

    const artifactResponse = await fetch(
      `${MAIL_ARTIFACT_URL}?func=${encodeURIComponent('umc:getArtifact')}&sid=${encodeURIComponent(sid)}&cguid=${cguid}`,
      {
        method: 'POST',
        headers: {
          Cookie: mailCookies,
          'Content-Type': 'text/xml; charset=utf-8',
          'Accept-Encoding': 'gzip',
          'User-Agent': 'okhttp/4.12.0',
        },
        signal: AbortSignal.timeout(30_000),
      },
    )
    const artifact = await artifactResponse.json().catch(() => null) as { var?: { artifact?: string } } | null
    const ticket = artifact?.var?.artifact ?? ''
    if (!ticket) throw DriverError.auth('139 Mail did not return the SSO artifact; paste a browser Authorization instead.')

    const request = {
      clientkey_decrypt: 'l3TryM&Q+X7@dzwk)qP',
      clienttype: '886',
      cpid: '507',
      dycpwd: ticket,
      extInfo: { ifOpenAccount: '0' },
      loginMode: '0',
      msisdn: username,
      pintype: '13',
      secinfo: sha1Hex(`fetion.com.cn:${ticket}`).toUpperCase(),
      version: '20250901',
    }
    const ssoResponse = await fetch(MAIL_SSO_URL, {
      method: 'POST',
      headers: {
        'hcy-cool-flag': '1',
        'x-huawei-channelSrc': '10246600',
        'x-sdk-channelSrc': '',
        'x-MM-Source': '0',
        'x-UserAgent': 'android|23116PN5BC|android15|1.2.6|||1440x3200|10246600',
        'x-DeviceInfo': '4|127.0.0.1|5|1.2.6|Xiaomi|23116PN5BC||02-00-00-00-00-00|android 15|1440x3200|android|||',
        'Content-Type': 'text/plain;charset=UTF-8',
        'Accept-Encoding': 'gzip',
        'User-Agent': 'okhttp/3.12.2',
      },
      body: aesCbcEncryptBase64(sortedJson(request), MAIL_KEY_1),
      signal: AbortSignal.timeout(30_000),
    })
    const layer1 = await ssoResponse.json().catch(() => null) as { data?: string } | null
    if (!layer1?.data) throw DriverError.auth('139 SSO did not return the inner token; paste a browser Authorization instead.')
    let inner: { authToken?: string; account?: string; userDomainId?: string }
    try {
      inner = JSON.parse(aesEcbDecryptHex(layer1.data, MAIL_KEY_2)) as typeof inner
    } catch {
      throw DriverError.upstream('139 SSO returned an unreadable token')
    }
    if (!inner.authToken || !inner.account) {
      throw DriverError.auth('139 SSO did not return an authorization token; paste a browser Authorization instead.')
    }
    const authorization = bytesToBase64(utf8(`pc:${inner.account}:${inner.authToken}`))
    await this.saveCredential({
      authorization,
      mailCookies,
      ...(inner.userDomainId ? { userDomainId: inner.userDomainId } : {}),
    })
    return authorization
  }
}
