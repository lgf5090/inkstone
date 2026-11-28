export const MUSIC_DEPRECATION_SUNSET = '2027-03-31T00:00:00Z'
export const MUSIC_DEPRECATION_SUNSET_HTTP = 'Wed, 31 Mar 2027 00:00:00 GMT'

export function musicDeprecationHeaders(successor?: string): Record<string, string> {
  return {
    Deprecation: 'true',
    Sunset: MUSIC_DEPRECATION_SUNSET_HTTP,
    ...(successor ? { Link: `<${successor}>; rel="successor-version"` } : {}),
  }
}

export function markMusicRouteDeprecated(
  context: { header(name: string, value: string): unknown },
  successor?: string,
): void {
  for (const [name, value] of Object.entries(musicDeprecationHeaders(successor))) context.header(name, value)
}
