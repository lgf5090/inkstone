
import { DriverError } from './contract'
import { ROUTE_URL, REFRESH_URL, DEFAULT_HOST, ROOT_PARENT_IDS, ROUTE_RETRY_CODES, utf8, bytesToBase64, base64ToText, randomString, formatTime, calSign, isAuthMessage } from './yun139-driver-support'
import type { PersonalItem, ApiPayload } from './yun139-driver-support'
import { Yun139DriverCredentials } from './yun139-driver-credentials'
export abstract class Yun139DriverLogin extends Yun139DriverCredentials {

  async login(force: boolean): Promise<void> {
    try {
      await this.doLogin(force)
    } catch (error) {
      if (error instanceof DriverError && error.kind === 'auth') {
        await this.ctx.markNeedsReauth(error.message)
      }
      throw error
    }
  }

  async doLogin(force: boolean): Promise<void> {
    this.pathIds.clear()
    this.authorization = this.ctx.credentials.authorization ?? ''
    this.account = this.extractAccount(this.authorization)
    this.personalHost = ''
    this.familyHost = ''
    this.groupHost = ''

    if (this.authorization && !(force && this.hasPassword())) {
      try {
        await this.refreshIfNeeded()
      } catch {
        // A failed refresh is only fatal when there is no password to fall back on; the probe below
        // decides that.
      }
      if (await this.probe()) return
      if (!this.hasPassword()) {
        throw DriverError.auth(
          '139 rejected the stored Authorization. Paste a fresh Authorization or browser Cookie from ' +
            'https://yun.139.com (the browser session is the only reliable way past 139 Mail risk control).',
        )
      }
      this.authorization = ''
      this.account = ''
    }

    if (!this.hasPassword()) {
      throw DriverError.auth(
        '139 needs an Authorization token or browser Cookie captured from https://yun.139.com, or an account ' +
          'and password (mail sign-in cannot pass a slider or SMS challenge; in that case paste a browser ' +
          'Authorization/Cookie).',
      )
    }

    this.authorization = await this.passwordLogin()
    this.account = this.extractAccount(this.authorization)
    await this.loadRoutes()
  }

  /** Refreshes a near-expiry PC token when the vault has the matching userDomainId. */
  async refreshIfNeeded(): Promise<void> {
    const auth = this.authString()
    if (!auth) return
    let decoded = ''
    try {
      decoded = base64ToText(auth)
    } catch {
      return
    }
    const pieces = decoded.split(':')
    if (pieces.length < 3) return
    const token = pieces.slice(2).join(':')
    const expiry = Number(token.split('|')[3])
    if (!Number.isFinite(expiry) || expiry <= 0) return
    if (expiry - Date.now() > 15 * 24 * 60 * 60 * 1000) return
    const userDomainId = (this.ctx.credentials.userDomainId ?? '').trim()
    if (!userDomainId) return

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json; charset=utf-8',
      app_auth: `Basic ${auth}`,
      app_cp: '1',
      authorization: `Basic ${auth}`,
      cp_version: '8.9.1.20260929',
      'x-yun-api-version': 'v1',
      'x-yun-app-channel': '10200153',
      'x-yun-op-type': '1',
      'x-yun-svc-type': '1',
      'x-yun-module-type': '1',
      'x-yun-market-source': '1',
      'x-yun-client-info': 'PC',
    }
    const response = await this.request(REFRESH_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ userDomainId }),
    })
    const payload = await response.json() as { success?: boolean; code?: string; data?: { token?: string } }
    const nextToken = payload.data?.token?.trim() ?? ''
    if (!payload.success || payload.code !== '0000' || !nextToken) return
    const authorization = bytesToBase64(utf8(`${pieces[0]}:${this.account}:${nextToken}`))
    this.authorization = authorization
    await this.saveCredential({ authorization })
  }

  async probe(): Promise<boolean> {
    try {
      await this.loadRoutes()
      if (this.type() === 'personal_new') {
        return Boolean(this.personalHost) && this.personalHost !== DEFAULT_HOST
      }
      await this.listFolderItems(this.rootId())
      return true
    } catch (error) {
      if (error instanceof DriverError && error.kind === 'rate_limit') throw error
      return false
    }
  }

  /** Signs and sends one request without raising business-level errors. */
  async rawPost<T extends ApiPayload = ApiPayload>(url: string, body: unknown): Promise<T> {
    const bodyText = JSON.stringify(body ?? {})
    const timestamp = formatTime(new Date())
    const random = randomString(16)
    const signature = calSign(bodyText, timestamp, random)
    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'CMS-DEVICE': 'default',
      Authorization: `Basic ${this.authString()}`,
      Caller: 'web',
      'Mcloud-Channel': '1000101',
      'Mcloud-Client': '10701',
      'Mcloud-Route': '001',
      'mcloud-channel': '1000101',
      'mcloud-client': '10701',
      'mcloud-sign': `${timestamp},${random},${signature}`,
      'mcloud-version': '7.14.0',
      Origin: 'https://yun.139.com',
      Referer: 'https://yun.139.com/w/',
      'x-DeviceInfo': '||9|7.14.0|chrome|120.0.0.0|||windows 10||zh-CN|||',
      'x-huawei-channelSrc': '10000034',
      'x-inner-ntwk': '2',
      'x-m4c-caller': 'PC',
      'x-m4c-src': '10002',
      'x-SvcType': this.type() === 'family' ? '2' : '1',
      'Inner-Hcy-Router-Https': '1',
      'X-Yun-Api-Version': 'v1',
      'X-Yun-App-Channel': '10000034',
      'X-Yun-Channel-Source': '10000034',
      'X-Yun-Client-Info': '||9|7.14.0|chrome|120.0.0.0|||windows 10||zh-CN|||dW5kZWZpbmVk||',
      'X-Yun-Module-Type': '100',
      'X-Yun-Svc-Type': '1',
    }
    const response = await this.request(url, { method: 'POST', headers, body: bodyText })
    const text = await response.text()
    try {
      return JSON.parse(text) as T
    } catch {
      throw DriverError.upstream('139 Cloud answered with a non-JSON body')
    }
  }

  async loadRoutes(): Promise<void> {
    const body = {
      userInfo: { userType: 1, accountType: 1, accountName: this.account },
      modAddrType: 1,
    }
    let payload: ApiPayload
    try {
      payload = await this.rawPost(ROUTE_URL, body)
    } catch (error) {
      if (this.type() === 'personal_new') throw error
      return
    }
    if (payload.success === false) {
      const message = payload.message ?? payload.msg ?? '139 route policy failed'
      if (isAuthMessage(message)) throw DriverError.auth(message)
      throw DriverError.upstream(message)
    }
    const policies = (payload.data as { routePolicyList?: Array<{ modName?: string; httpsUrl?: string }> } | undefined)
      ?.routePolicyList ?? []
    for (const policy of policies) {
      const host = (policy.httpsUrl ?? '').replace(/\/+$/, '')
      if (!host) continue
      if (policy.modName === 'personal') this.personalHost = host
      else if (policy.modName === 'family') this.familyHost = host
      else if (policy.modName === 'group') this.groupHost = host
    }
    if (this.type() === 'personal_new' && (!this.personalHost || this.personalHost === DEFAULT_HOST)) {
      throw DriverError.upstream(
        '139 personal_new needs the routed personal host from queryRoutePolicy; the default host ' +
          'silently ignores parentFileId and always lists the root.',
      )
    }
  }

  /** Candidate URLs in the same order as the reference so a healthy account makes one request. */
  buildRequestUrls(path: string): string[] {
    if (path.startsWith('http://') || path.startsWith('https://')) return [path]
    if (path.startsWith('/orchestration/')) return [`${DEFAULT_HOST}${path}`]

    const host = this.type() === 'personal_new'
      ? this.personalHost
      : this.type() === 'family'
        ? this.familyHost
        : this.type() === 'group'
          ? this.groupHost
          : DEFAULT_HOST
    if (this.type() === 'personal_new' && (!host || host === DEFAULT_HOST)) {
      throw DriverError.upstream('139 personal_new has no routed personal host')
    }

    const bases: string[] = []
    const pushBase = (value: string): void => {
      const base = value.replace(/\/+$/, '')
      if (base && !bases.includes(base)) bases.push(base)
    }
    pushBase(host || DEFAULT_HOST)
    pushBase((host || DEFAULT_HOST)
      .replace(/\/hcy\/orchestration\/?$/i, '/orchestration')
      .replace(/\/hcy\/?$/i, ''))

    const urls: string[] = []
    const pushUrl = (value: string): void => {
      if (value && !urls.includes(value)) urls.push(value)
    }
    for (const base of bases) {
      let pathname = ''
      try {
        pathname = new URL(base).pathname.replace(/\/+$/, '')
      } catch {
        pathname = ''
      }
      if (pathname.endsWith('/orchestration')) {
        pushUrl(`${base}${path}`)
      } else if (pathname && pathname !== '/') {
        pushUrl(`${base}${path}`)
        pushUrl(`${base}/orchestration${path}`)
      } else {
        pushUrl(`${base}/orchestration${path}`)
        pushUrl(`${base}${path}`)
      }
    }
    return urls
  }

  detectWrongListing(parentId: string, items: unknown): string | null {
    const wanted = parentId.trim()
    if (!wanted || ROOT_PARENT_IDS.has(wanted)) return null
    if (!Array.isArray(items)) return null
    for (const raw of items) {
      const item = raw as PersonalItem
      const id = String(item.fileId ?? item.catalogId ?? item.catalogID ?? '')
      if (id && id === wanted) {
        return `the listing contains the requested folder itself ("${item.name}", id=${wanted}); ` +
          'the server ignored parentFileId and returned the parent directory'
      }
    }
    return null
  }

  /** A signed API call with route-candidate fallback and the wrong-listing self check. */
  async api<T extends ApiPayload = ApiPayload>(
    path: string,
    body: unknown,
    validate?: (payload: T) => string | null,
  ): Promise<T> {
    const candidates = this.buildRequestUrls(path)
    let lastError: DriverError | null = null
    for (const candidate of candidates) {
      try {
        const payload = await this.rawPost<T>(candidate, body)
        if (payload?.success === false) {
          const code = String(payload.code ?? '')
          const message = payload.message ?? payload.msg ?? `139 Cloud answered code ${code}`
          if (ROUTE_RETRY_CODES.has(code)) {
            lastError = DriverError.upstream(message)
            continue
          }
          if (isAuthMessage(message) || code === '401' || code === '403') throw DriverError.auth(message)
          throw DriverError.upstream(message)
        }
        const rejected = validate?.(payload) ?? null
        if (rejected) {
          lastError = DriverError.upstream(rejected)
          continue
        }
        return payload
      } catch (error) {
        if (error instanceof DriverError) {
          const routeMissing = error.kind === 'not_found' ||
            (error.kind === 'upstream' && /route not found/i.test(error.message))
          if (routeMissing) {
            lastError = error
            continue
          }
        }
        throw error
      }
    }
    throw lastError ?? DriverError.upstream(`139 Cloud did not answer ${path}`)
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await this.withAuth(work)
    } catch (error) {
      if (error instanceof DriverError && error.kind === 'auth') {
        await this.ctx.markNeedsReauth(error.message)
      }
      throw error
    }
  }
}
