
import { base64ToText } from './yun139-driver-support'
import type { Yun139Type } from './yun139-driver-support'
import { Yun139DriverBase } from './yun139-driver-base'
export abstract class Yun139DriverCredentials extends Yun139DriverBase {

  type(): Yun139Type {
    const value = this.configText('type', 'personal_new')
    return value === 'personal' || value === 'family' || value === 'group' ? value : 'personal_new'
  }

  cloudId(): string {
    return this.configText('cloudId').trim()
  }

  rootId(): string {
    const configured = this.configText('rootFolderId').trim()
    if (configured) return configured
    switch (this.type()) {
      case 'personal':
        return 'root'
      case 'group':
        return this.cloudId()
      case 'family':
        return '/'
      default:
        return '/'
    }
  }

  username(): string {
    return this.configText('username').trim()
  }

  password(): string {
    return this.ctx.credentials.password ?? ''
  }

  mailCookies(): string {
    return this.ctx.credentials.mailCookies ?? ''
  }

  hasPassword(): boolean {
    return Boolean(this.username() && this.password())
  }

  authString(): string {
    return this.authorization.trim().replace(/^Basic\s+/i, '')
  }

  extractAccount(authorization: string): string {
    const text = authorization.trim().replace(/^Basic\s+/i, '')
    if (!text) return ''
    try {
      const decoded = base64ToText(text)
      const pieces = decoded.split(':')
      return pieces.length >= 2 ? pieces[1] ?? '' : ''
    } catch {
      return ''
    }
  }
}
