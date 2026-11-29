import { isHttpUrl, type NavCheckError, type NavCheckLevel, type NavCheckResult } from '@shared/nav/model'
import { guardedFetch } from './safe-fetch'

function levelFor(status: number): NavCheckLevel {
  if (status >= 200 && status < 400) return 'ok'
  if (status === 404 || status === 410) return 'broken'
  if (status >= 400 && status < 500) return 'warning'
  return 'broken'
}

function failure(url: string, started: number, errorCode: NavCheckError, finalUrl?: string): NavCheckResult {
  const level: NavCheckLevel = errorCode === 'invalid_url' || errorCode === 'blocked_target' || errorCode === 'dns_unavailable' ? 'skipped' : 'broken'
  return { url, status: null, ok: false, level, durationMs: Date.now() - started, errorCode, finalUrl }
}

export async function checkOne(url: string): Promise<NavCheckResult> {
  const started = Date.now()
  if (!isHttpUrl(url)) return { url, status: null, ok: false, level: 'skipped', durationMs: 0, errorCode: 'invalid_url' }
  let result = await guardedFetch(url, { method: 'HEAD', timeoutMs: 8000, maxRedirects: 5 })
  if (!result.error && (result.response.status === 405 || result.response.status === 403)) {
    await result.response.body?.cancel().catch(() => null)
    result = await guardedFetch(url, { method: 'GET', timeoutMs: 8000, maxRedirects: 5 })
  } else if (result.error && result.error !== 'blocked_target' && result.error !== 'invalid_url' && result.error !== 'dns_unavailable') {
    result = await guardedFetch(url, { method: 'GET', timeoutMs: 8000, maxRedirects: 5 })
  }
  if (result.error) return failure(url, started, result.error, result.finalUrl)
  await result.response.body?.cancel().catch(() => null)
  const level = levelFor(result.response.status)
  return {
    url,
    status: result.response.status,
    ok: level === 'ok',
    level,
    durationMs: Date.now() - started,
    ...(level === 'broken' ? { errorCode: 'http_error' as const } : {}),
    ...(result.finalUrl !== url ? { finalUrl: result.finalUrl } : {}),
  }
}
