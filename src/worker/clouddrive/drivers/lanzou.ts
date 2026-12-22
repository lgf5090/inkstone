/**
 * Lanzou cloud drive driver.
 *
 * Ported from `OpenList-Worker/src/backend/drivers/lanzou`: the personal-disk `doupload.php` task
 * protocol, the share-page HTML/JS scraping (`filemoreajax.php`, `ajaxfile.php`, the `/fn?` iframe),
 * and the Alibaba WAF `acw_sc__v2` challenge solver all follow it.
 *
 * The WAF cookie is domain scoped, so it is kept per host and replayed; the personal cookie is
 * merged from every `Set-Cookie` and written back through the vault. Lanzou has no upload API a
 * Worker can use, so `upload` is explicitly unsupported.
 */
import { findCloudDriveDriver } from '@shared/clouddrive/drivers'
import {
  DriverError,
  type DriverContext,
  type DriverEntry,
  type DriverListOptions,
  type DriverListResult,
  type DriverUploadOptions,
  type MountDriver,
} from './contract'
import {
  cookieHeader,
  mergeResponseCookies,
  parseCookies,
  type CookieJar,
} from './cookies'
import {
  HttpDriverBase,
  collectPages,
  driverFileName,
  driverParentPath,
  driverPath,
} from './http'
import type { LanzouItem, LanzouRawItem, LanzouShareLink } from './lanzou-support'
import { COOKIE_EXPIRED_MSG, DEFAULT_BASE_URL, DEFAULT_SHARE_URL, DEFAULT_USER_AGENT, MAX_SHARE_PAGES, SHARE_DOMAINS, calcAcwScV2, decodeSegment, findLanzouFileId, getJSFunctionByName, htmlJsonToMap, isLanzouFileShare, itemEntry, parseLanzouShareFileMeta, parseLanzouSize, parseLanzouSubFolders, parseLanzouTime, rawToItem, removeJSComment, removeNotes, safeHost, withHost, probeLanzouDirectLink } from './lanzou-support'

/** Lanzou shows a relative timestamp (`3 days ago`, `yesterday`) or an absolute date. */

/** `12.5 M`, `500 K`, `1024 B` → bytes. */

/** Reads the `data: { ... }` / `data: 'a=b&c=d'` object a Lanzou page hands to its ajax calls. */

class LanzouDriver extends HttpDriverBase implements MountDriver {
  readonly definition = findCloudDriveDriver('lanzou')!
  readonly capabilities = this.definition.capabilities

  private jar: CookieJar = {}
  private readonly acw = new Map<string, string>()
  private readonly pathIds = new Map<string, string>()
  private uid = ''
  private vei = ''
  private workingShareHost = ''

  constructor(ctx: DriverContext) {
    super(ctx)
  }

  private mode(): 'cookie' | 'account' | 'url' {
    const type = this.configText('type', 'cookie').trim()
    return type === 'account' || type === 'url' ? type : 'cookie'
  }

  private baseUrl(): string {
    return (this.configText('baseUrl', DEFAULT_BASE_URL).trim() || DEFAULT_BASE_URL).replace(/\/+$/, '')
  }

  private userAgent(): string {
    return this.configText('userAgent', '').trim() || DEFAULT_USER_AGENT
  }

  private shareBase(): string {
    const raw = this.configText('shareUrl', '').trim()
    if (!raw) return DEFAULT_SHARE_URL
    try {
      const parsed = new URL(raw)
      return `${parsed.protocol}//${parsed.host}`
    } catch {
      return DEFAULT_SHARE_URL
    }
  }

  private configuredShareId(): string {
    const raw = this.configText('shareUrl', '').trim()
    if (raw) {
      try {
        const parsed = new URL(raw)
        const last = parsed.pathname.split('/').filter(Boolean).pop() ?? ''
        if (last) return last
      } catch {
        // A bare share id in shareUrl is accepted below.
      }
      if (!/^https?:/i.test(raw)) return raw.replace(/^\//, '')
    }
    return this.configText('rootFolderId', '').trim()
  }

  private rootId(): string {
    if (this.mode() === 'url') return this.configuredShareId()
    return this.configText('rootFolderId', '-1').trim() || '-1'
  }

  private sharePassword(): string {
    return (this.ctx.credentials.sharePassword ?? '').trim()
  }

  protected async login(force: boolean): Promise<void> {
    const mode = this.mode()
    const stored = (this.ctx.credentials.cookie ?? '').trim()
    this.jar = parseCookies(stored)
    if (mode === 'url') return
    if (mode === 'account') {
      const account = this.configText('account', '').trim()
      const password = (this.ctx.credentials.password ?? '').trim()
      if (!account || !password) {
        throw DriverError.auth('Lanzou account mode needs both an account and a password.')
      }
      if (force || !stored) {
        await this.signIn(account, password)
      } else {
        try {
          await this.initVeiAndUid()
          return
        } catch (error) {
          if (!(error instanceof DriverError) || error.kind !== 'auth') throw error
          await this.signIn(account, password)
        }
      }
      await this.initVeiAndUid()
      return
    }
    if (!stored) {
      throw DriverError.auth('Lanzou cookie mode needs a browser cookie (ylogin / phpdisk_info).')
    }
    await this.initVeiAndUid()
  }

  private async signIn(account: string, password: string): Promise<void> {
    const host = 'up.woozooo.com'
    for (let attempt = 0; attempt < 3; attempt++) {
      const challenge = this.acw.get(host)
      const response = await this.request('https://up.woozooo.com/mlogin.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Referer: 'https://pc.woozooo.com',
          'User-Agent': this.userAgent(),
          ...(challenge ? { Cookie: `acw_sc__v2=${challenge}` } : {}),
        },
        body: new URLSearchParams({
          task: '3',
          uid: account,
          pwd: password,
          setSessionId: '',
          setSig: '',
          setScene: '',
          setTocen: '',
          formhash: '',
        }).toString(),
      })
      await this.absorbCookies(response, host)
      const text = await response.text()
      if (text.includes('acw_sc__v2')) {
        this.acw.set(host, calcAcwScV2(text))
        continue
      }
      let payload: { zt?: number; info?: string }
      try {
        payload = JSON.parse(text) as { zt?: number; info?: string }
      } catch {
        throw DriverError.upstream(`Lanzou login returned an unexpected body: ${text.slice(0, 200)}`)
      }
      if (Number(payload.zt) !== 1) {
        throw DriverError.auth(`Lanzou login failed: ${payload.info ?? 'empty answer'}`)
      }
      const cookie = cookieHeader(this.jar)
      if (cookie) await this.saveCredential({ cookie })
      return
    }
    throw DriverError.auth('Lanzou login kept hitting the WAF challenge; try a browser cookie instead.')
  }

  private async initVeiAndUid(): Promise<void> {
    const html = await this.requestText(`${this.baseUrl()}/mydisk.php?item=files&action=index`)
    const uidMatch = html.match(/uid=([^'"&;]+)/)
    if (!uidMatch?.[1]) throw DriverError.auth(COOKIE_EXPIRED_MSG)
    this.uid = uidMatch[1]
    const clean = removeNotes(html)
    try {
      this.vei = htmlJsonToMap(clean).vei ?? ''
    } catch {
      const fallback = html.match(/['"]?vei['"]?\s*:\s*['"]?([^'",\s]+)['"]?/)
      this.vei = fallback?.[1] ?? ''
    }
  }

  private async absorbCookies(response: Response, host: string): Promise<void> {
    const before = cookieHeader(this.jar)
    mergeResponseCookies(this.jar, response)
    const after = cookieHeader(this.jar)
    if (after !== before && this.mode() !== 'url') {
      await this.saveCredential({ cookie: after })
    }
    const acw = this.jar.acw_sc__v2
    if (acw) this.acw.set(host, acw)
  }

  private isShareHost(host: string): boolean {
    return host === safeHost(this.shareBase()) || (SHARE_DOMAINS as readonly string[]).includes(host)
  }

  /**
   * One text request with WAF handling: replay the per-host acw_sc__v2 cookie, solve a fresh
   * challenge and retry, persist rotated cookies, and fail over between the share domains when a
   * CDN edge blocks the worker's egress IP.
   */
  private async requestText(
    url: string,
    method: 'GET' | 'POST' = 'GET',
    body?: Record<string, string>,
    referer?: string,
  ): Promise<string> {
    const host = safeHost(url)
    const shareRequest = this.isShareHost(host)
    let target = url
    if (shareRequest && this.workingShareHost && host !== this.workingShareHost) {
      target = withHost(url, this.workingShareHost)
    }
    try {
      return await this.executeText(target, method, body, referer)
    } catch (error) {
      const blocked = shareRequest && error instanceof DriverError &&
        (error.kind === 'auth' || /HTTP 40[35]/.test(error.message))
      if (!blocked) throw error
      const targetHost = safeHost(target)
      for (const domain of SHARE_DOMAINS) {
        if (domain === targetHost) continue
        try {
          const text = await this.executeText(withHost(target, domain), method, body, referer)
          this.workingShareHost = domain
          return text
        } catch (nextError) {
          const stillBlocked = nextError instanceof DriverError &&
            (nextError.kind === 'auth' || /HTTP 40[35]/.test(nextError.message))
          if (!stillBlocked) throw nextError
        }
      }
      throw error
    }
  }

  private async executeText(
    url: string,
    method: 'GET' | 'POST',
    body: Record<string, string> | undefined,
    referer: string | undefined,
  ): Promise<string> {
    const host = safeHost(url)
    for (let attempt = 0; attempt < 3; attempt++) {
      const cookieJar: CookieJar = { ...this.jar }
      if (url.includes('/file/')) cookieJar.down_ip = '1'
      const challenge = this.acw.get(host)
      if (challenge) cookieJar.acw_sc__v2 = challenge
      const origin = (() => {
        try {
          return new URL(url).origin
        } catch {
          return ''
        }
      })()
      const shareRequest = this.isShareHost(host)
      const effectiveReferer = referer || (shareRequest ? `${origin}/` : this.baseUrl())
      const headers: Record<string, string> = {
        Referer: effectiveReferer,
        'User-Agent': this.userAgent(),
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'X-Requested-With': 'XMLHttpRequest',
        Accept: '*/*',
      }
      try {
        if (safeHost(effectiveReferer) === host) headers.Origin = origin
      } catch {
        // A malformed referer simply means no Origin header.
      }
      const cookie = cookieHeader(cookieJar)
      if (cookie) headers.Cookie = cookie
      if (method === 'POST' && body) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
      }
      const response = await this.request(url, {
        method,
        headers,
        body: method === 'POST' && body ? new URLSearchParams(body).toString() : undefined,
      })
      await this.absorbCookies(response, host)
      const text = await response.text()
      if (text.includes('acw_sc__v2')) {
        this.acw.set(host, calcAcwScV2(text))
        continue
      }
      return text
    }
    throw DriverError.upstream('Lanzou kept answering with a WAF challenge')
  }

  private async personal(params: Record<string, string>): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({ uid: this.uid, vei: this.vei })
    const text = await this.requestText(`${this.baseUrl()}/doupload.php?${query.toString()}`, 'POST', params)
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(text) as Record<string, unknown>
    } catch {
      throw DriverError.upstream(`Lanzou answered a non-JSON body: ${text.slice(0, 200)}`)
    }
    const zt = Number(payload.zt)
    if (zt === 9) {
      if (this.mode() === 'account') {
        await this.login(true)
        return await this.personal(params)
      }
      throw DriverError.auth(COOKIE_EXPIRED_MSG)
    }
    if (zt !== 1 && zt !== 2 && zt !== 4) {
      throw DriverError.upstream(
        String(payload.inf ?? payload.info ?? `Lanzou rejected the task (zt=${zt})`),
      )
    }
    return payload
  }

  private async getFolders(folderId: string): Promise<LanzouItem[]> {
    const payload = await this.personal({ task: '47', folder_id: folderId || this.rootId() })
    const list = Array.isArray(payload.text) ? payload.text : []
    return list.map((raw) => rawToItem(raw as LanzouRawItem, true))
  }

  private async getFilesPage(folderId: string, page: number): Promise<LanzouItem[]> {
    const payload = await this.personal({
      task: '5',
      folder_id: folderId || this.rootId(),
      pg: String(page),
    })
    const list = Array.isArray(payload.text) ? payload.text : []
    return list.map((raw) => rawToItem(raw as LanzouRawItem, false))
  }

  private async getAllItems(folderId: string): Promise<{ items: LanzouItem[]; truncated: boolean }> {
    const folders = await this.getFolders(folderId)
    const files = await collectPages<LanzouItem>(async ({ page }) => {
      const list = await this.getFilesPage(folderId, page)
      return { items: list, next: list.length > 0 ? String(page) : null }
    }, { mode: 'page', maxPages: MAX_SHARE_PAGES })
    return { items: [...folders, ...files.items], truncated: files.truncated }
  }

  private async resolveFolderId(path: string): Promise<string> {
    const clean = driverPath(path)
    const root = this.rootId()
    if (clean === '/') {
      if (!root) throw DriverError.invalid('The Lanzou share id is missing from shareUrl/rootFolderId')
      return root
    }
    const segments = clean.split('/').filter(Boolean)
    let parent = root
    let prefix = ''
    let index = 0
    for (; index < segments.length; index++) {
      prefix = `${prefix}/${segments[index]}`
      const cached = this.pathIds.get(prefix)
      if (!cached) break
      parent = cached
    }
    for (; index < segments.length; index++) {
      const raw = segments[index]!
      const decoded = decodeSegment(raw)
      prefix = `${prefix}/${raw}`
      const items = this.mode() === 'url'
        ? (await this.shareListing(parent, this.sharePassword(), 1)).items
        : (await this.getAllItems(parent)).items
      const folder = items.find((item) => {
        if (!item.isFolder) return false
        return item.name === raw || item.name === decoded || item.id === raw || item.id === decoded
      })
      if (!folder?.id) throw DriverError.notFound(`Lanzou folder not found: ${decoded}`)
      parent = folder.id
      this.pathIds.set(prefix, parent)
    }
    return parent
  }

  private async resolveEntry(path: string): Promise<LanzouItem> {
    const clean = driverPath(path)
    if (clean === '/') throw DriverError.notFound('The root is a folder, not a file')
    const name = driverFileName(clean)
    const decoded = decodeSegment(name)
    const parentId = await this.resolveFolderId(driverParentPath(clean))
    const items = this.mode() === 'url'
      ? (await this.shareListing(parentId, this.sharePassword(), 1)).items
      : (await this.getAllItems(parentId)).items
    const found = items.find((item) => {
      return item.name === name || item.name === decoded || item.id === name || item.id === decoded
    })
    if (!found) throw DriverError.notFound(`Lanzou entry not found: ${decoded}`)
    if (found.isFolder && found.id) this.pathIds.set(clean, found.id)
    return found
  }

  private async sharePage(shareId: string): Promise<string> {
    const html = await this.requestText(`${this.shareBase()}/${shareId.replace(/^\//, '')}`)
    if (html.includes('\u53d6\u6d88\u5206\u4eab')) throw DriverError.notFound('The Lanzou share was cancelled')
    if (html.includes('\u6587\u4ef6\u4e0d\u5b58\u5728')) throw DriverError.notFound('The Lanzou share does not exist')
    return html
  }

  

  

  

  private async shareFilePage(
    shareId: string,
    html: string,
    pwd: string,
    page: number,
  ): Promise<{ items: LanzouItem[]; next: string | null }> {
    let form: Record<string, string> = {}
    try {
      form = htmlJsonToMap(removeNotes(html))
    } catch {
      form = {}
    }
    form.pwd = pwd || this.sharePassword()
    form.pg = String(page)
    const text = await this.requestText(
      `${this.shareBase()}/filemoreajax.php`,
      'POST',
      form,
      `${this.shareBase()}/${shareId}`,
    )
    let payload: { zt?: number; text?: unknown }
    try {
      payload = JSON.parse(text) as { zt?: number; text?: unknown }
    } catch {
      throw DriverError.upstream('Lanzou share pagination returned HTML instead of JSON (WAF challenge or page template change)')
    }
    if (Number(payload.zt) !== 1 || !Array.isArray(payload.text) || payload.text.length === 0) {
      return { items: [], next: null }
    }
    const items = payload.text.map((raw) =>
      rawToItem(raw as LanzouRawItem, false, form.pwd),
    )
    return { items, next: String(page + 1) }
  }

  private async shareListing(
    shareId: string,
    pwd: string,
    page?: number,
  ): Promise<{ items: LanzouItem[]; next: string | null; truncated: boolean }> {
    if (!shareId) throw DriverError.invalid('The Lanzou share id is missing')
    const html = await this.sharePage(shareId)
    if (isLanzouFileShare(html)) {
      return { items: [parseLanzouShareFileMeta(shareId, html, this.sharePassword())], next: null, truncated: false }
    }
    const folders = (page === undefined || page === 1) ? parseLanzouSubFolders(html) : []
    if (page !== undefined) {
      const result = await this.shareFilePage(shareId, html, pwd, Math.max(1, page))
      return { items: [...folders, ...result.items], next: result.next, truncated: result.next !== null }
    }
    const files: LanzouItem[] = []
    let next: string | null = '1'
    let truncated = false
    for (let round = 0; next !== null; round++) {
      if (round >= MAX_SHARE_PAGES) {
        truncated = true
        break
      }
      const result = await this.shareFilePage(shareId, html, pwd, Number(next) || 1)
      files.push(...result.items)
      next = result.next
    }
    return { items: [...folders, ...files], next: null, truncated }
  }

  /**
   * Resolves a single share page into a real download address: password pages go through
   * `ajaxfile.php`, public pages first follow the `/fn?` iframe. The resulting `/file/` URL is then
   * probed for its redirect so `directLink` returns the address a client can use.
   */
  private async resolveShareLink(shareId: string, pwd: string): Promise<LanzouShareLink> {
    const cleanId = shareId.replace(/^\//, '')
    const pageUrl = `${this.shareBase()}/${cleanId}`
    const rawPage = await this.sharePage(cleanId)
    const page = removeJSComment(removeNotes(rawPage))
    let baseUrl = ''
    let downloadUrl = ''
    let name = cleanId

    const needsPassword = page.includes('pwdload') || page.includes('passwddiv')
    if (needsPassword) {
      const fnCode = getJSFunctionByName(page, 'down_p')
      const params = htmlJsonToMap(fnCode, page)
      params.p = pwd || this.sharePassword()
      const fileId = findLanzouFileId(fnCode) || findLanzouFileId(page)
      if (!fileId) throw DriverError.upstream('Lanzou share page had no file id')
      const payload = await this.shareAjax(params, fileId, pageUrl)
      baseUrl = `${String(payload.dom ?? '')}/file`
      downloadUrl = `${baseUrl}/${String(payload.url ?? '')}`
    } else {
      const iframe = page.match(/<iframe[^>]*?src=["']([^"']+)["']/i) ||
        page.match(/href=["'](\/fn\?[^"']+)["']/i) ||
        page.match(/["'](\/fn\?[^"']+)["']/i)
      if (!iframe?.[1]) throw DriverError.upstream('Lanzou share page had no download iframe')
      const path = iframe[1]
      const iframeUrl = `${this.shareBase()}${path.startsWith('/') ? '' : '/'}${path}`
      const nextPage = removeNotes(await this.requestText(iframeUrl, 'GET', undefined, pageUrl))
      const params = htmlJsonToMap(nextPage, nextPage)
      const fileId = findLanzouFileId(nextPage)
      if (!fileId) throw DriverError.upstream('Lanzou download page had no file id')
      const payload = await this.shareAjax(params, fileId, iframeUrl)
      baseUrl = `${String(payload.dom ?? '')}/file`
      downloadUrl = `${baseUrl}/${String(payload.url ?? '')}`
      const nameMatch = page.match(
        /<title>(.+?) - \u84dd\u594f\u4e91<\/title>|id="filenajax">(.+?)<\/div>|var filename = ['"](.+?)['"];|<div class="filethetext"[^>]*>([^<>]+)<\/div>/i,
      )
      if (nameMatch) {
        for (let index = 1; index < nameMatch.length; index++) {
          if (nameMatch[index]) {
            name = nameMatch[index]!.trim()
            break
          }
        }
      }
    }

    if (!downloadUrl || downloadUrl.endsWith('/undefined')) {
      throw DriverError.upstream('Lanzou did not hand back a download address')
    }
    const direct = await probeLanzouDirectLink(downloadUrl, baseUrl, this.userAgent(), this.jar)
    const sizeMatch = page.match(/\u5927\u5c0f\W*([0-9.]+\s*[bkm]+)/i)
    const timeMatch = page.match(/\d+\s*[\u79d2\u5929\u5206\u5c0f][\u949f\u65f6]?\u524d|[\u6628\u524d]\u5929|\d{4}-\d{2}-\d{2}/)
    return {
      url: direct,
      name,
      size: sizeMatch?.[1] ? parseLanzouSize(sizeMatch[1]) : 0,
      modifiedAt: timeMatch?.[0] ? parseLanzouTime(timeMatch[0]) : 0,
    }
  }

  

  private async shareAjax(
    params: Record<string, string>,
    fileId: string,
    referer: string,
  ): Promise<Record<string, unknown>> {
    const text = await this.requestText(
      `${this.shareBase()}/ajaxfile.php?file=${fileId}`,
      'POST',
      params,
      referer,
    )
    let payload: Record<string, unknown>
    try {
      payload = JSON.parse(text) as Record<string, unknown>
    } catch {
      throw DriverError.upstream('Lanzou ajaxfile.php answered a non-JSON body')
    }
    if (Number(payload.zt) !== 1) {
      throw DriverError.upstream(
        String(payload.info ?? payload.text ?? `Lanzou rejected the share request (zt=${payload.zt})`),
      )
    }
    return payload
  }

  

  private async fileLink(item: LanzouItem): Promise<string> {
    if (item.url) return item.url
    if (this.mode() === 'url') {
      const link = await this.resolveShareLink(item.id, item.pwd || this.sharePassword())
      item.url = link.url
      return link.url
    }
    const payload = await this.personal({ task: '22', file_id: item.id })
    const info = (payload.info ?? {}) as { f_id?: string; id?: string; pwd?: string }
    const shareId = String(info.f_id ?? info.id ?? '')
    if (!shareId) throw DriverError.upstream('Lanzou did not return a share id for that file')
    const link = await this.resolveShareLink(shareId, String(info.pwd ?? ''))
    item.url = link.url
    return link.url
  }

  async list(path: string, options: DriverListOptions = {}): Promise<DriverListResult> {
    driverPath(path)
    return await this.withAuth(async () => {
      const folderId = await this.resolveFolderId(path)
      if (this.mode() === 'url') {
        const listing = await this.shareListing(folderId, this.sharePassword(), options.page)
        return {
          entries: listing.items.map(itemEntry),
          cursor: listing.next,
          truncated: options.page !== undefined ? listing.next !== null : listing.truncated,
        }
      }
      if (options.page !== undefined) {
        const page = Math.max(1, options.page)
        const folders = page === 1 ? await this.getFolders(folderId) : []
        const files = await this.getFilesPage(folderId, page)
        const next = files.length > 0 ? String(page + 1) : null
        return {
          entries: [...folders, ...files].map(itemEntry),
          cursor: next,
          truncated: next !== null,
        }
      }
      const all = await this.getAllItems(folderId)
      return { entries: all.items.map(itemEntry), cursor: null, truncated: all.truncated }
    })
  }

  async stat(path: string): Promise<DriverEntry> {
    driverPath(path)
    return await this.withAuth(async () => {
      const clean = driverPath(path)
      if (clean === '/') {
        return { name: 'root', kind: 'folder', size: 0, modifiedAt: 0, ref: this.rootId() }
      }
      return itemEntry(await this.resolveEntry(clean))
    })
  }

  async read(path: string, range?: string | null): Promise<Response> {
    driverPath(path)
    return await this.withAuth(async () => {
      const item = await this.resolveEntry(path)
      if (item.isFolder) throw DriverError.unsupported('A folder cannot be read as a file')
      const url = await this.fileLink(item)
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': this.userAgent(),
          Referer: this.mode() === 'url' ? this.shareBase() : this.baseUrl(),
          ...(range ? { Range: range } : {}),
        },
        signal: AbortSignal.timeout(30_000),
      })
      if (!response.ok && response.status !== 206) {
        await response.body?.cancel().catch(() => undefined)
        throw DriverError.upstream(`Lanzou download failed (HTTP ${response.status})`)
      }
      return response
    })
  }

  async directLink(path: string): Promise<string | null> {
    driverPath(path)
    return await this.withAuth(async () => {
      const item = await this.resolveEntry(path)
      if (item.isFolder) return null
      return await this.fileLink(item)
    })
  }

  async upload(path: string, _body: Uint8Array | ReadableStream, _options: DriverUploadOptions): Promise<void> {
    driverPath(path)
    throw DriverError.unsupported(
      'Lanzou has no upload endpoint this worker can drive; upload through the Lanzou web UI instead.',
    )
  }

  async mkdir(path: string): Promise<void> {
    driverPath(path)
    this.requirePersonal('mkdir')
    return await this.withAuth(async () => {
      const clean = driverPath(path)
      if (clean === '/') throw DriverError.invalid('A folder name is required')
      const name = driverFileName(clean)
      const parentId = await this.resolveFolderId(driverParentPath(clean))
      await this.personal({ task: '2', parent_id: parentId, folder_name: name, folder_description: '' })
      this.pathIds.clear()
    })
  }

  async rename(path: string, newName: string): Promise<void> {
    driverPath(path)
    if (!newName || newName === '.' || newName === '..' || newName.includes('/')) {
      throw DriverError.invalid('The new name is invalid')
    }
    this.requirePersonal('rename')
    return await this.withAuth(async () => {
      const item = await this.resolveEntry(path)
      if (item.isFolder) {
        throw DriverError.unsupported('Lanzou cannot rename a folder; only files can be renamed.')
      }
      await this.personal({ task: '46', file_id: item.id, file_name: newName, type: '2' })
      this.pathIds.clear()
    })
  }

  async move(fromPath: string, toPath: string): Promise<void> {
    driverPath(fromPath)
    driverPath(toPath)
    this.requirePersonal('move')
    return await this.withAuth(async () => {
      const item = await this.resolveEntry(fromPath)
      if (item.isFolder) {
        throw DriverError.unsupported('Lanzou cannot move a folder; only files can be moved.')
      }
      const target = driverPath(toPath)
      if (target === '/') throw DriverError.invalid('A destination entry name is required')
      const targetParent = await this.resolveFolderId(driverParentPath(target))
      await this.personal({ task: '20', file_id: item.id, folder_id: targetParent })
      this.pathIds.clear()
    })
  }

  async remove(path: string): Promise<void> {
    driverPath(path)
    this.requirePersonal('remove')
    return await this.withAuth(async () => {
      const item = await this.resolveEntry(path)
      if (item.isFolder) {
        await this.personal({ task: '3', folder_id: item.id })
      } else {
        await this.personal({ task: '6', file_id: item.id })
      }
      this.pathIds.clear()
    })
  }

  private requirePersonal(action: string): void {
    if (this.mode() === 'url') {
      throw DriverError.unsupported(`A public Lanzou share cannot ${action}; mount it in cookie or account mode.`)
    }
  }

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      await this.authenticate(false)
      if (this.mode() === 'url') {
        await this.sharePage(this.rootId())
        return { ok: true, message: 'The Lanzou share is reachable' }
      }
      await this.getFolders(this.rootId())
      return { ok: true, message: 'Lanzou is reachable and the cookie is accepted' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Lanzou is unavailable' }
    }
  }
}

export function createLanzouDriver(ctx: DriverContext): MountDriver {
  return new LanzouDriver(ctx)
}
