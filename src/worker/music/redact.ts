/**
 * Log-safe URL rendering for music upstreams: keeps scheme/host/path for debugging while removing
 * userinfo, sensitive query parameter values and fragments. Replacements use a callback because
 * `$1` in a literal replacement would not refer to an absent capture group.
 */
const SENSITIVE_QUERY = /^(?:token|access_?token|refresh_?token|key|api_?key|sign|signature|auth|authorization|cookie|password|passwd|pwd|secret|ticket|expires|e|r|st|uid|userid)$/i

export function redactUrlForLog(raw: string, maxLength = 240): string {
  try {
    const url = new URL(raw)
    url.username = ''
    url.password = ''
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_QUERY.test(key)) url.searchParams.set(key, '[redacted]')
    }
    return url.toString().slice(0, maxLength)
  } catch {
    return raw.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        const url = new URL(match)
        url.username = ''
        url.password = ''
        url.hash = ''
        return url.toString()
      } catch {
        return '[url]'
      }
    }).slice(0, maxLength)
  }
}