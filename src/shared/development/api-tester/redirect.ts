import type { HttpMethod } from './types'

/**
 * RFC 9110: a 303 always makes the follow a GET, while 301/302 do it only for a POST — the same
 * rule browsers apply. 307/308 keep the method and body. The relay and the explicit cross-origin
 * follow share this so a redirected POST is never replayed as a POST where it should not be.
 */
export function followedRedirectMethod(method: HttpMethod, status: number): HttpMethod {
  if (status === 303) return 'GET'
  if ((status === 301 || status === 302) && method === 'POST') return 'GET'
  return method
}
