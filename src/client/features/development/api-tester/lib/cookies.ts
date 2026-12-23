import { newApiTesterId } from '@shared/development/api-tester/ids'
import { isValidCookieName, isValidCookieValue } from '@shared/development/api-tester/cookies'
import type { CookieRecord, ResponseResult } from '@shared/development/api-tester/types'

const MAX_COOKIES = 500

/**
 * Two-label public suffixes a hostname can sit under. The list is deliberately short: the
 * domain-match rule below already refuses every `Domain` that is not a suffix of the host that set
 * it, and this only has to cover the suffixes where that rule would still let one cookie reach
 * unrelated sites — `foo.co.uk` may name `co.uk`.
 */
const PUBLIC_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'me.uk', 'ac.uk', 'gov.uk', 'net.uk', 'sch.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'net.nz', 'org.nz',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'go.jp',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'com.hk', 'org.hk', 'edu.hk', 'gov.hk',
  'com.tw', 'org.tw', 'edu.tw', 'gov.tw',
  'co.kr', 'or.kr', 'ne.kr', 're.kr', 'go.kr',
  'co.in', 'net.in', 'org.in', 'gen.in', 'firm.in', 'ac.in', 'gov.in', 'edu.in',
  'com.sg', 'net.sg', 'org.sg', 'edu.sg', 'gov.sg',
  'com.my', 'net.my', 'org.my', 'edu.my', 'gov.my',
  'co.id', 'or.id', 'ac.id', 'go.id', 'web.id',
  'com.ph', 'net.ph', 'org.ph', 'gov.ph', 'edu.ph',
  'co.th', 'in.th', 'ac.th', 'go.th', 'or.th',
  'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn',
  'com.br', 'net.br', 'org.br', 'gov.br', 'edu.br',
  'com.mx', 'net.mx', 'org.mx', 'gob.mx', 'edu.mx',
  'com.ar', 'net.ar', 'org.ar', 'gov.ar', 'edu.ar',
  'com.co', 'net.co', 'org.co', 'gov.co', 'edu.co',
  'com.pe', 'net.pe', 'org.pe', 'gob.pe', 'edu.pe',
  'com.ve', 'net.ve', 'org.ve', 'gob.ve', 'edu.ve',
  'com.uy', 'net.uy', 'org.uy', 'gub.uy', 'edu.uy',
  'com.ec', 'net.ec', 'org.ec', 'gob.ec', 'edu.ec',
  'com.bo', 'net.bo', 'org.bo', 'gob.bo', 'edu.bo',
  'com.py', 'net.py', 'org.py', 'gov.py', 'edu.py',
  'co.za', 'net.za', 'org.za', 'gov.za', 'ac.za',
  'co.ke', 'or.ke', 'ne.ke', 'go.ke', 'ac.ke',
  'co.ng', 'com.ng', 'net.ng', 'org.ng', 'gov.ng', 'edu.ng',
  'co.ug', 'or.ug', 'ne.ug', 'go.ug', 'ac.ug',
  'co.tz', 'or.tz', 'ne.tz', 'go.tz', 'ac.tz',
  'co.zm', 'co.zw', 'com.mt', 'com.cy', 'com.gr', 'com.pt', 'com.es', 'com.it',
  'com.pl', 'com.ro', 'com.hr', 'com.rs', 'com.ba', 'com.mk', 'com.al', 'com.ge',
  'com.am', 'com.az', 'com.kz', 'com.uz', 'com.mn', 'com.kh', 'com.la', 'com.bn',
  'com.mm', 'com.np', 'com.bd', 'com.lk', 'com.af', 'com.iq', 'com.jo', 'com.lb',
  'com.om', 'com.qa', 'com.kw', 'com.bh', 'com.ae', 'com.ye', 'com.sy', 'com.ly',
  'com.tn', 'com.dz', 'com.ma', 'co.ma', 'com.eg', 'com.sa', 'com.gh', 'com.sv',
  'com.hn', 'com.ni', 'com.gt', 'com.pa', 'com.do', 'co.cr', 'com.pr', 'com.jm',
  'com.tt', 'com.bs', 'com.bz', 'com.ky', 'com.ag', 'com.vc', 'com.gd', 'com.lc',
  'com.dm', 'com.kn', 'com.ms', 'com.tc', 'com.vg', 'com.ai', 'com.uz',
])

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\./, '')
}

/** RFC 6265 domain matching, with the leading dot treated as optional. */
function domainMatches(host: string, domain: string): boolean {
  if (!domain) return false
  return host === domain || host.endsWith(`.${domain}`)
}

/** A single label is always a TLD, so the list only has to name the multi-label ones. */
function isPublicSuffix(domain: string): boolean {
  return !domain.includes('.') || PUBLIC_SUFFIXES.has(domain)
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (!cookiePath || cookiePath === '/') return true
  if (!requestPath.startsWith(cookiePath)) return false
  return requestPath.length === cookiePath.length || cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/'
}

export function cookieMatches(cookie: CookieRecord, url: URL, now = Date.now()): boolean {
  if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) return false
  if (cookie.secure && url.protocol !== 'https:') return false
  return domainMatches(hostOf(url), cookie.domain) && pathMatches(url.pathname || '/', cookie.path)
}

/**
 * Keeps the jar bounded without discarding the rows the user is still relying on.
 *
 * Expired rows go first; past that the oldest write loses. The previous `slice(0, MAX)` dropped the
 * cookies learned most recently — the ones a live session had just refreshed — which made a jar at its
 * ceiling shed exactly the wrong half.
 */
function pruneJar(cookies: readonly CookieRecord[], now: number): CookieRecord[] {
  const live = cookies.filter((cookie) => cookie.expiresAt === undefined || cookie.expiresAt > now)
  if (live.length <= MAX_COOKIES) return live
  const byAge = [...live].sort((left, right) => (left.updatedAt ?? 0) - (right.updatedAt ?? 0))
  return byAge.slice(byAge.length - MAX_COOKIES)
}

/** The `Cookie` header value for a request, longest path first as browsers do. */
export function cookieHeaderFor(url: URL, cookies: readonly CookieRecord[], now = Date.now()): string {
  const matching = cookies
    .filter((cookie) => cookieMatches(cookie, url, now) && isValidCookieName(cookie.name) && isValidCookieValue(cookie.value))
    .sort((left, right) => right.path.length - left.path.length)
  return matching.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ')
}

/** Applies a response's Set-Cookie list to the jar, keeping one row per name/domain/path. */
export function mergeResponseCookies(
  existing: readonly CookieRecord[],
  result: Pick<ResponseResult, 'cookies' | 'url'>,
  now = Date.now(),
): CookieRecord[] {
  if (!result.cookies || result.cookies.length === 0) return [...existing]
  let url: URL
  try {
    url = new URL(result.url)
  } catch {
    return [...existing]
  }
  const byId = new Map<string, CookieRecord>()
  for (const cookie of existing) {
    if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) continue
    byId.set(`${cookie.name}\u0000${cookie.domain}\u0000${cookie.path}`, cookie)
  }
  const host = hostOf(url)
  for (const cookie of result.cookies) {
    // The relay already drops pairs outside the RFC 6265 grammar; checking again keeps an older
    // relay response or a hand-edited one from putting control characters into the Cookie header.
    if (!isValidCookieName(cookie.name) || !isValidCookieValue(cookie.value)) continue
    const attribute = cookie.domain?.replace(/^\./, '').toLowerCase()
    // RFC 6265 §5.3: a Domain that does not domain-match the host that set it, or that names a public
    // suffix, makes the cookie one the jar refuses outright. Re-homing it on the response host would
    // still let `evil.example` plant a cookie, and honouring it would let one site reach every other
    // site under the suffix.
    if (attribute && (!domainMatches(host, attribute) || isPublicSuffix(attribute))) continue
    // RFC 6265bis §5.4.7: `SameSite=None` without `Secure` is refused by every browser, so a jar that
    // keeps it would send a cookie the real client never would.
    if (cookie.sameSite === 'None' && cookie.secure !== true) continue
    const domain = attribute ?? host
    const path = cookie.path || '/'
    const key = `${cookie.name}\u0000${domain}\u0000${path}`
    if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
      byId.delete(key)
      continue
    }
    const previous = byId.get(key)
    byId.set(key, {
      id: previous?.id ?? newApiTesterId(),
      name: cookie.name,
      value: cookie.value,
      domain,
      path,
      expiresAt: cookie.expiresAt,
      secure: cookie.secure === true ? true : undefined,
      httpOnly: cookie.httpOnly === true ? true : undefined,
      sameSite: cookie.sameSite,
      updatedAt: now,
    })
  }
  return pruneJar([...byId.values()], now)
}
