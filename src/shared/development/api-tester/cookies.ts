/**
 * RFC 6265 cookie-name and cookie-value grammar.
 *
 * A `Set-Cookie` pair that survives parsing is later sent back in a `Cookie` header. Control
 * characters or separators there would split that header or make the relay refuse the next request
 * with a generic error, so a cookie outside the grammar is dropped at both ends of the wire.
 */
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const COOKIE_OCTETS = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/

export function isValidCookieName(name: string): boolean {
  return COOKIE_NAME.test(name)
}

/** Accepts both `*cookie-octet` and the quoted `DQUOTE *cookie-octet DQUOTE` spelling. */
export function isValidCookieValue(value: string): boolean {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return COOKIE_OCTETS.test(value.slice(1, -1))
  }
  return COOKIE_OCTETS.test(value)
}