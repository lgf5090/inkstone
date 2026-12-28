export type MusicRedirectFailure = 'blocked' | 'missing_location' | 'too_many'

type MusicUrlPolicy = (raw: string) => URL | null

export function isMusicRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

export function withoutCredentialHeaders(headers?: HeadersInit): Headers {
  const next = new Headers(headers)
  next.delete('cookie')
  next.delete('authorization')
  return next
}

export async function followMusicRedirects(
  rawUrl: string,
  policy: MusicUrlPolicy,
  send: (url: string, crossOrigin: boolean) => Promise<Response>,
  fail: (reason: MusicRedirectFailure) => never,
): Promise<Response> {
  let url = policy(rawUrl)
  if (!url) fail('blocked')
  const origin = url.origin
  for (let redirects = 0; ; redirects += 1) {
    const response = await send(url.toString(), url.origin !== origin)
    if (!isMusicRedirect(response.status)) return response
    const location = response.headers.get('location')
    await response.body?.cancel().catch(() => undefined)
    if (!location) fail('missing_location')
    if (redirects >= 3) fail('too_many')
    let next: URL | null = null
    try {
      next = policy(new URL(location, url).toString())
    } catch {
      next = null
    }
    if (!next) fail('blocked')
    url = next
  }
}
