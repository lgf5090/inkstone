import { parseSecuritySettings, type ImgbedSecuritySettings } from '@shared/imgbed/settings'
import { getSettingsGroup } from './store'

const CORS_SETTINGS_TTL_MS = 30_000

interface CachedCorsSecurity {
  security: ImgbedSecuritySettings
  loadedAt: number
}

const cache = new WeakMap<D1Database, CachedCorsSecurity>()

export async function getImgbedCorsSecurity(db: D1Database): Promise<ImgbedSecuritySettings> {
  const cached = cache.get(db)
  if (cached && Date.now() - cached.loadedAt < CORS_SETTINGS_TTL_MS) return cached.security
  const security = parseSecuritySettings(await getSettingsGroup(db, 'security'))
  cache.set(db, { security, loadedAt: Date.now() })
  return security
}

export function invalidateImgbedCorsSecurity(db: D1Database): void {
  cache.delete(db)
}